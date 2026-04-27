"""
Commitment — a per-threat record of which rule has claimed responsibility
for handling it and which aircraft have been dispatched.

Replaces the old "edge-trigger reset" semantics in the playbook executor
where every rule firing cleared every other rule's fired-entity history.
That mechanism produced thrash: a single trigger fire reopened the door
for 7 other rules to re-fire on threats they had already handled.

The commitment ledger inverts the question:
  - Old: "have I (rule X) already fired on entity E?"
  - New: "is there any LIVE commitment for entity E? if yes, no rule fires
    on it; if no, the highest-priority matching rule claims it."

Lifecycle of a commitment:
  CREATED   when a rule fires on a fresh threat and dispatches aircraft
  HOLDING   while assigned aircraft are still alive AND threat is alive
  EXPIRED   when one of:
              - threat dies / leaves detection range
              - all assigned aircraft are dead or RTBing
              - HARD_TIMEOUT_TICKS elapsed (escape valve for stuck cmds)

Once expired, the threat becomes claimable again — so a re-emerging
threat (e.g. enemy bomber that was lost in fog and re-detected) lets
rules re-fire WITHOUT the carpet-bombing reset of every other rule.

Also tracks per-asset commit counts for the budget enforcer, since
it's the same data: aircraft committed to defending asset A is the
union of aircraft on commitments whose threat is targeting A.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


# How long a commitment can hold without proof-of-life from either threat
# or aircraft before being force-expired. 60 ticks ~= 5 hours of sim time
# at the default 5-min tick. Long enough that legitimate intercepts don't
# expire mid-flight; short enough that orphaned commitments don't deadlock
# the ledger forever.
HARD_TIMEOUT_TICKS = 60


@dataclass
class Commitment:
    """
    One in-flight intercept / response. Mutable: the executor updates
    `aircraft_ids` if a pilot reflex pulls a member off mid-mission, and
    flips `is_active` to False when expired.
    """
    threat_id: str
    rule_name: str
    aircraft_ids: list[str]
    target_asset_id: str | None        # which friendly asset the threat is
                                       # threatening — keys the commit budget
    created_tick: int
    expires_tick: int
    is_active: bool = True
    # Bookkeeping for the chat / replay layer.
    rationale: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "threat_id": self.threat_id,
            "rule_name": self.rule_name,
            "aircraft_ids": list(self.aircraft_ids),
            "target_asset_id": self.target_asset_id,
            "created_tick": self.created_tick,
            "expires_tick": self.expires_tick,
            "is_active": self.is_active,
            "rationale": self.rationale,
        }


@dataclass
class CommitmentLedger:
    """
    All live commitments for one running simulation. Owned by ExecutorState.

    Fast lookups by threat_id (claimed?) and by target_asset_id (budget).
    """
    by_threat: dict[str, Commitment] = field(default_factory=dict)
    history: list[Commitment] = field(default_factory=list)

    def is_claimed(self, threat_id: str) -> bool:
        c = self.by_threat.get(threat_id)
        return c is not None and c.is_active

    def claim(self, commitment: Commitment) -> None:
        # Replaces any prior expired commitment for the same threat —
        # history keeps the old one so it shows up in the replay.
        prior = self.by_threat.get(commitment.threat_id)
        if prior is not None and prior is not commitment:
            self.history.append(prior)
        self.by_threat[commitment.threat_id] = commitment

    def assigned_to_asset(self, asset_id: str) -> int:
        """Sum of live aircraft committed to defending one asset."""
        if not asset_id:
            return 0
        n = 0
        for c in self.by_threat.values():
            if c.is_active and c.target_asset_id == asset_id:
                n += len(c.aircraft_ids)
        return n

    def reap(
        self,
        tick: int,
        live_threat_ids: set[str],
        live_aircraft_ids: set[str],
    ) -> list[Commitment]:
        """
        Mark commitments expired when:
          - threat is no longer detected (live_threat_ids), OR
          - all assigned aircraft are dead / not airborne
            (live_aircraft_ids — set of currently airborne friendly ids), OR
          - HARD_TIMEOUT_TICKS elapsed.

        Returns the commitments that JUST expired this tick.
        """
        just_expired: list[Commitment] = []
        for c in list(self.by_threat.values()):
            if not c.is_active:
                continue
            still_assigned = [
                aid for aid in c.aircraft_ids if aid in live_aircraft_ids
            ]
            threat_alive = c.threat_id in live_threat_ids
            timed_out = tick >= c.expires_tick

            if (not threat_alive) or (not still_assigned) or timed_out:
                c.is_active = False
                self.history.append(c)
                just_expired.append(c)
                # Drop from active map so the threat is claimable again.
                # We keep the history copy for replay/debug.
                self.by_threat.pop(c.threat_id, None)

        return just_expired
