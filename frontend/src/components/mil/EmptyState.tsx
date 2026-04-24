import Link from "next/link";
import type { ReactNode } from "react";

export function EmptyState({
  title,
  description,
  ctaLabel,
  ctaHref,
  ctaOnClick,
  icon = "○",
}: {
  title: string;
  description?: ReactNode;
  ctaLabel?: string;
  ctaHref?: string;
  ctaOnClick?: () => void;
  icon?: string;
}) {
  const cta = ctaLabel && ctaHref ? (
    <Link
      href={ctaHref}
      className="mil-btn mil-btn-primary inline-block mt-4 no-underline"
    >
      {ctaLabel}
    </Link>
  ) : ctaLabel ? (
    <button onClick={ctaOnClick} className="mil-btn mil-btn-primary mt-4">
      {ctaLabel}
    </button>
  ) : null;

  return (
    <div className="text-center py-10 px-4 border border-dashed border-mil bg-surface-0">
      <div className="text-2xl text-dim mb-2">{icon}</div>
      <div className="mil-heading text-sm mb-1">{title}</div>
      {description && (
        <div className="text-xs text-dim max-w-sm mx-auto leading-relaxed">
          {description}
        </div>
      )}
      {cta}
    </div>
  );
}
