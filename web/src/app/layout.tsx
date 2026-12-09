import type { Metadata } from "next";
import Script from "next/script";
import "./globals.css";

export const metadata: Metadata = {
  title: "ReelFlow — Big ideas, beautifully explained",
  description: "Turn the things you wonder about into short, cinematic videos that make the complicated click.",
  icons: {
    icon: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,100..1000;1,9..40,100..1000&display=swap"
          rel="stylesheet"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap"
          rel="stylesheet"
        />
        <Script
          src="https://cdn.tailwindcss.com?plugins=forms,container-queries"
          strategy="beforeInteractive"
        />
        <script
          id="tailwind-config"
          dangerouslySetInnerHTML={{
            __html: `
              window.tailwind = window.tailwind || {};
              window.tailwind.config = {
                darkMode: "class",
                theme: {
                  extend: {
                    colors: {
                      /* ── Stitch Design System: ReelFlow "Cinema Amber" ── */
                      /* Source: Stitch Screen 11 — Video Review & Captions        */

                      /* Surfaces (unchanged — dark cinema theme) */
                      "background": "#111412",
                      "surface": "#111412",
                      "surface-dim": "#111412",
                      "surface-container-lowest": "#0c0f0d",
                      "surface-container-low": "#191c1a",
                      "surface-container": "#1d201e",
                      "surface-container-high": "#282b28",
                      "surface-container-highest": "#323533",
                      "surface-bright": "#373a37",
                      "surface-variant": "#323533",
                      "surface-tint": "#fabc4d",
                      "inverse-surface": "#e1e3df",
                      "inverse-on-surface": "#2e312f",

                      /* On-surface tokens */
                      "on-surface": "#e1e3df",
                      "on-background": "#e1e3df",
                      "on-surface-variant": "#d4c4b0",

                      /* Outline tokens */
                      "outline": "#9d8f7c",
                      "outline-variant": "#504535",

                      /* ── Amber/Gold Primary (Stitch Cinema Amber) ── */
                      "primary": "#ffc665",
                      "primary-fixed": "#ffdead",
                      "primary-fixed-dim": "#fabc4d",
                      "primary-container": "#e5a93c",
                      "on-primary": "#432c00",
                      "on-primary-fixed": "#281900",
                      "on-primary-fixed-variant": "#604100",
                      "on-primary-container": "#5e4000",
                      "inverse-primary": "#7e5700",

                      /* ── Green Secondary (completion/success) ── */
                      "secondary": "#9bd3b0",
                      "secondary-fixed": "#b7efcb",
                      "secondary-fixed-dim": "#9bd3b0",
                      "secondary-container": "#1d5238",
                      "on-secondary": "#003921",
                      "on-secondary-fixed": "#002112",
                      "on-secondary-fixed-variant": "#1a5036",
                      "on-secondary-container": "#8ec5a3",

                      /* ── Coral Tertiary ── */
                      "tertiary": "#ffc1af",
                      "tertiary-fixed": "#ffdbd0",
                      "tertiary-fixed-dim": "#ffb59f",
                      "tertiary-container": "#ff997a",
                      "on-tertiary": "#5b1a05",
                      "on-tertiary-fixed": "#3a0a00",
                      "on-tertiary-fixed-variant": "#793019",
                      "on-tertiary-container": "#772f18",

                      /* Error */
                      "error": "#ffb4ab",
                      "error-container": "#93000a",
                      "on-error": "#690005",
                      "on-error-container": "#ffdad6"
                    },
                    borderRadius: {
                      DEFAULT: "0.125rem",
                      lg: "0.25rem",
                      xl: "0.5rem",
                      full: "0.75rem"
                    },
                    spacing: {
                      "gutter-desktop": "1.5rem",
                      "space-md": "1rem",
                      "margin": "1rem",
                      "space-lg": "1.5rem",
                      "margin-desktop": "2.5rem",
                      "gutter": "1rem",
                      "space-xl": "2.5rem",
                      "margin-tablet": "1.5rem",
                      "space-xs": "0.25rem",
                      "space-sm": "0.5rem"
                    },
                    fontFamily: {
                      "headline-xl": ["DM Sans"],
                      "headline-lg-mobile": ["DM Sans"],
                      "body-lg": ["DM Sans"],
                      "body-sm": ["DM Sans"],
                      "label-md": ["DM Sans"],
                      "headline-xl-mobile": ["DM Sans"],
                      "label-caps": ["DM Sans"],
                      "headline-sm": ["DM Sans"],
                      "headline-md": ["DM Sans"],
                      "code-timecode": ["DM Sans"],
                      "body-md": ["DM Sans"],
                      "headline-lg": ["DM Sans"]
                    },
                    fontSize: {
                      "headline-xl": ["40px", { lineHeight: "48px", letterSpacing: "-0.02em", fontWeight: "600" }],
                      "headline-lg-mobile": ["24px", { lineHeight: "32px", letterSpacing: "-0.01em", fontWeight: "500" }],
                      "body-lg": ["16px", { lineHeight: "26px", letterSpacing: "0em", fontWeight: "400" }],
                      "body-sm": ["13px", { lineHeight: "18px", letterSpacing: "0.01em", fontWeight: "400" }],
                      "label-md": ["12px", { lineHeight: "16px", letterSpacing: "0.02em", fontWeight: "500" }],
                      "headline-xl-mobile": ["30px", { lineHeight: "38px", letterSpacing: "-0.015em", fontWeight: "600" }],
                      "label-caps": ["11px", { lineHeight: "16px", letterSpacing: "0.08em", fontWeight: "600" }],
                      "headline-sm": ["18px", { lineHeight: "24px", letterSpacing: "0em", fontWeight: "500" }],
                      "headline-md": ["22px", { lineHeight: "28px", letterSpacing: "-0.01em", fontWeight: "500" }],
                      "code-timecode": ["12px", { lineHeight: "16px", letterSpacing: "0.04em", fontWeight: "500" }],
                      "body-md": ["14px", { lineHeight: "22px", letterSpacing: "0.005em", fontWeight: "400" }],
                      "headline-lg": ["32px", { lineHeight: "40px", letterSpacing: "-0.015em", fontWeight: "500" }]
                    }
                  }
                }
              };
            `,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
