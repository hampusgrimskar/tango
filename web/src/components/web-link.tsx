// Links to web pages in agent replies (components/markdown.tsx), with the logo of GitHub or GitLab
// in front of links there. The GitHub mark is from Simple Icons
// (CC0), the GitLab one from the svgl registry.
import type { ComponentProps } from "react"

// In their real colours: GitHub's mark is black, white on dark themes; GitLab's is three oranges.
const LOGOS = {
  github: {
    viewBox: "0 0 24 24",
    paths: (
      <path
        className="fill-foreground"
        d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
      />
    ),
  },
  gitlab: {
    viewBox: "0 0 32 32",
    paths: (
      <>
        <path className="fill-[var(--tg-logo-gitlab)]" d="m31.46 12.78-.04-.12-4.35-11.35A1.14 1.14 0 0 0 25.94.6c-.24 0-.47.1-.66.24-.19.15-.33.36-.39.6l-2.94 9h-11.9l-2.94-9A1.14 1.14 0 0 0 6.07.58a1.15 1.15 0 0 0-1.14.72L.58 12.68l-.05.11a8.1 8.1 0 0 0 2.68 9.34l.02.01.04.03 6.63 4.97 3.28 2.48 2 1.52a1.35 1.35 0 0 0 1.62 0l2-1.52 3.28-2.48 6.67-5h.02a8.09 8.09 0 0 0 2.7-9.36Z" />
        <path className="fill-[var(--tg-logo-gitlab-mid)]" d="m31.46 12.78-.04-.12a14.75 14.75 0 0 0-5.86 2.64l-9.55 7.24 6.09 4.6 6.67-5h.02a8.09 8.09 0 0 0 2.67-9.36Z" />
        <path className="fill-[var(--tg-logo-gitlab-light)]" d="m9.9 27.14 3.28 2.48 2 1.52a1.35 1.35 0 0 0 1.62 0l2-1.52 3.28-2.48-6.1-4.6-6.07 4.6Z" />
        <path className="fill-[var(--tg-logo-gitlab-mid)]" d="M6.44 15.3a14.71 14.71 0 0 0-5.86-2.63l-.05.12a8.1 8.1 0 0 0 2.68 9.34l.02.01.04.03 6.63 4.97 6.1-4.6-9.56-7.24Z" />
      </>
    ),
  },
}

/** Whose logo a link gets: github.com, gitlab.com and self-hosted gitlab.* hosts. */
function forgeOf(href: string): keyof typeof LOGOS | null {
  const host = URL.parse(href)?.hostname.replace(/^www\./, "")
  if (host === "github.com") return "github"
  if (host?.startsWith("gitlab.")) return "gitlab"
  return null
}

/** Opens outside the app (Electron routes it to the default browser). */
export function WebLink({ href, children, ...props }: ComponentProps<"a">) {
  const forge = href ? forgeOf(href) : null
  const logo = forge && (
    <svg viewBox={LOGOS[forge].viewBox} aria-hidden className="mr-1 inline size-[0.95em] align-[-0.1em]">
      {LOGOS[forge].paths}
    </svg>
  )
  // The logo stays on the line of the link's first word, or of "PR #12".
  const [, first, rest] = (logo && typeof children === "string" && /^((?:(?:PR|MR) )?\S+)([\s\S]*)$/.exec(children)) || []
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-tg-link underline decoration-tg-link/50 underline-offset-2 hover:decoration-current"
    >
      {first ? (
        <>
          <span className="whitespace-nowrap">
            {logo}
            {first}
          </span>
          {rest}
        </>
      ) : (
        <>
          {logo}
          {children}
        </>
      )}
    </a>
  )
}
