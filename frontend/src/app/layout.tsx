import type { Metadata } from "next";
import { Geist_Mono } from "next/font/google";
import "./globals.css";
import { KeyboardHelp } from "@/components/mil/KeyboardHelp";
import { ToastProvider } from "@/components/mil/Toast";

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "BOREAL PASSAGE // C2 CONSOLE",
  description: "Tactical simulation command console",
};

// Inline script that strips browser-extension-injected attributes from the
// root <html>/<body> *before* React hydrates. Combined with
// suppressHydrationWarning below this is belt-and-suspenders — Next.js 16
// dev overlay still surfaces "won't be patched up" warnings even with
// suppressHydrationWarning, so we make the DOM literally match SSR.
//
// Why these specific attribute names: Grammarly, ColorZilla, LanguageTool,
// and Dark Reader are the most common offenders; their attributes are
// well-documented and stable. New offenders can be added to either list.
const STRIP_EXTENSION_ATTRS = `
(function () {
  var bodyAttrs = [
    'data-new-gr-c-s-check-loaded',
    'data-gr-ext-installed',
    'data-new-gr-c-s-loaded',
    'cz-shortcut-listen',
    'data-lt-installed',
    'spellcheck'
  ];
  var htmlAttrs = ['style'];
  function strip() {
    if (document.body) {
      for (var i = 0; i < bodyAttrs.length; i++) {
        document.body.removeAttribute(bodyAttrs[i]);
      }
    }
    if (document.documentElement) {
      // Only strip the inline style if it looks extension-injected.
      var s = document.documentElement.getAttribute('style') || '';
      if (s.indexOf('transition-property') !== -1 || s.indexOf('margin-right') !== -1) {
        document.documentElement.removeAttribute('style');
      }
    }
  }
  // Run once now (in case body already exists), then on DOM ready, then via
  // an observer for late-arriving extension mutations.
  strip();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', strip);
  }
  if (typeof MutationObserver !== 'undefined') {
    var obs = new MutationObserver(strip);
    obs.observe(document.documentElement, { attributes: true });
    if (document.body) obs.observe(document.body, { attributes: true });
    // Also rebind once body exists if it didn't yet
    document.addEventListener('DOMContentLoaded', function () {
      if (document.body) obs.observe(document.body, { attributes: true });
    });
  }
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: STRIP_EXTENSION_ATTRS }} />
      </head>
      <body className="min-h-full" suppressHydrationWarning>
        <ToastProvider>
          {children}
          <KeyboardHelp />
        </ToastProvider>
      </body>
    </html>
  );
}
