'use client'

import { useEffect } from 'react'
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

/**
 * iOS Safari zooms the page when a text field below 16px is focused, and
 * Agentation's note field is 13px. Agentation renders everything inside the
 * open shadow root of its `<agentation-toolbar>` host (plus a light-DOM
 * `[data-agentation-portal]` wrapper), so page CSS cannot reach the field:
 * the rule is injected into each of those roots instead. Touch devices only
 * (`hover: none` and `pointer: coarse`), so desktop keeps Agentation's own size.
 */
const IOS_ZOOM_FIX_ATTR = 'data-deltalytix-ios-zoom-fix'
const AGENTATION_ROOTS = 'agentation-toolbar, [data-agentation-portal]'
const TOUCH_ONLY = '@media (hover: none) and (pointer: coarse)'
const FIELDS = 'textarea, input, select'

// Inside a shadow root the fields are matched directly.
const SHADOW_ROOT_CSS = `${TOUCH_ONLY} { ${FIELDS} { font-size: 16px !important; } }`
// In the page, scope the rule to Agentation's own wrappers.
const DOCUMENT_CSS = `${TOUCH_ONLY} { ${AGENTATION_ROOTS
  .split(', ')
  .flatMap((root) => FIELDS.split(', ').map((field) => `${root} ${field}`))
  .join(', ')} { font-size: 16px !important; } }`

function injectFix(parent: HTMLElement | ShadowRoot, css: string) {
  if (parent.querySelector(`style[${IOS_ZOOM_FIX_ATTR}]`)) return
  const style = document.createElement('style')
  style.setAttribute(IOS_ZOOM_FIX_ATTR, '')
  style.textContent = css
  parent.appendChild(style)
}

function useAgentationIosZoomFix() {
  useEffect(() => {
    injectFix(document.head, DOCUMENT_CSS)
    let frame = 0
    const patchShadowRoots = () => {
      frame = 0
      document.querySelectorAll(AGENTATION_ROOTS).forEach((host) => {
        if (host.shadowRoot) injectFix(host.shadowRoot, SHADOW_ROOT_CSS)
      })
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(patchShadowRoots)
    }
    patchShadowRoots()
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
}

function AgentationWithIosZoomFix({ endpoint }: { endpoint?: string }) {
  useAgentationIosZoomFix()
  if (!Agentation) return null
  return endpoint ? <Agentation endpoint={endpoint} /> : <Agentation />
}

export function AgentationToolbar() {
  if (!Agentation) return null
  return (
    <AgentationWithIosZoomFix
      endpoint={process.env.NEXT_PUBLIC_AGENTATION_ENDPOINT}
    />
  )
}
