import type { Metadata } from "next";
import { Space_Grotesk, JetBrains_Mono, Inter } from "next/font/google";
import "./globals.css";
import { KeyboardHelp } from "@/components/mil/KeyboardHelp";
import { ToastProvider } from "@/components/mil/Toast";

const spaceGrotesk = Space_Grotesk({
  variable: "--font-space-grotesk",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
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
  function strip() {
    if (document.body) {
      for (var i = 0; i < bodyAttrs.length; i++) {
        document.body.removeAttribute(bodyAttrs[i]);
      }
    }
    if (document.documentElement) {
      var s = document.documentElement.getAttribute('style') || '';
      if (s.indexOf('transition-property') !== -1 || s.indexOf('margin-right') !== -1) {
        document.documentElement.removeAttribute('style');
      }
    }
  }
  strip();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', strip);
  }
  if (typeof MutationObserver !== 'undefined') {
    var obs = new MutationObserver(strip);
    obs.observe(document.documentElement, { attributes: true });
    if (document.body) obs.observe(document.body, { attributes: true });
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
      className={`${spaceGrotesk.variable} ${jetbrainsMono.variable} ${inter.variable} h-full antialiased`}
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
