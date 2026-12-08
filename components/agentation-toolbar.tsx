'use client'

import dynamic from 'next/dynamic'

/**
 * Agentation (https://github.com/benjitaylor/agentation) is a visual feedback
 * toolbar for design review: click an element, add a note, copy markdown for a
 * coding agent. It is a dev tool and must never reach real users.
 *
 * It only exists in builds made with `NEXT_PUBLIC_AGENTATION=1` (a private
 * preview build). `NEXT_PUBLIC_*` values are inlined at build time, so in every
 * other build (production, beta, Vercel previews) the condition below is a
 * constant `false` and the `import('agentation')` is removed from the bundle.
 *
 * Optionally set `NEXT_PUBLIC_AGENTATION_ENDPOINT` to sync annotations to an
 * `agentation-mcp` server.
 */
const Agentation =
  process.env.NEXT_PUBLIC_AGENTATION === '1'
    ? dynamic(() => import('agentation').then((mod) => mod.Agentation), {
        ssr: false,
      })
    : null

export function AgentationToolbar() {
  if (!Agentation) return null

  const endpoint = process.env.NEXT_PUBLIC_AGENTATION_ENDPOINT
  return endpoint ? <Agentation endpoint={endpoint} /> : <Agentation />
}
