import { useGSAP } from '@gsap/react'
import type { Transition, Variants } from 'framer-motion'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(useGSAP, ScrollTrigger)

export { gsap, ScrollTrigger, useGSAP }

/** Confident deceleration used by Framer and GSAP motion across the app. */
export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1]

/** Shared tab and route transition. */
export const tabTransition: Transition = { duration: 0.28, ease: EASE_OUT }

/** Reveal children with a short stagger when their group enters the viewport. */
export const stagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.04 } },
}

/** Routine section and card entrance. Kept short so content never waits. */
export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 18 },
  show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_OUT } },
}

/** Fade-only entrance for larger panels or places where movement would distract. */
export const fadeIn: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.4, ease: EASE_OUT } },
}

/** Reveal once, slightly before the element is fully on screen. */
export const revealViewport = { once: true, amount: 0.2 }
