import { useRef, type PointerEvent, type ReactNode } from 'react'
import { gsap, useGSAP } from '../lib/motion'

/** A small GSAP pull toward the pointer. Only active for fine pointers with motion allowed. */
export function Magnetic({ children, strength = 0.22 }: { children: ReactNode; strength?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  useGSAP(() => () => {
    if (ref.current) gsap.killTweensOf(ref.current)
  }, { scope: ref })

  const canPull = () =>
    window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const move = (event: PointerEvent<HTMLSpanElement>) => {
    if (!ref.current || !canPull()) return
    const box = ref.current.getBoundingClientRect()
    gsap.to(ref.current, {
      x: (event.clientX - (box.left + box.width / 2)) * strength,
      y: (event.clientY - (box.top + box.height / 2)) * strength,
      duration: 0.35,
      ease: 'power3.out',
      overwrite: 'auto',
    })
  }

  const leave = () => {
    if (!ref.current) return
    gsap.to(ref.current, {
      x: 0,
      y: 0,
      duration: 0.5,
      ease: 'power3.out',
      overwrite: 'auto',
    })
  }

  return (
    <span ref={ref} className="magnetic" onPointerMove={move} onPointerLeave={leave}>
      {children}
    </span>
  )
}
