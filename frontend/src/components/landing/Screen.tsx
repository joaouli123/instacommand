import type { CSSProperties, ReactNode } from "react"
import { Lock } from "lucide-react"
import styles from "./landing.module.css"

/** A real screenshot of the product (example account), saved in public/landing as <name>-s/-m/-l.webp: 800px, 1440px and full size. */
export type Shot = {
  name: string
  /** the page of the app it shows, as it appears in the address bar */
  path: string
  alt: string
  width: number
  height: number
  /** where the camera creeps in on the stage (a CSS transform-origin) */
  focus?: string
}

export function ShotImage({ shot, sizes, priority = false }: { shot: Shot; sizes: string; priority?: boolean }) {
  const base = `/landing/${shot.name}`
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static files already optimized to WebP in three widths
    <img
      src={`${base}-m.webp`}
      srcSet={`${base}-s.webp 800w, ${base}-m.webp 1440w, ${base}-l.webp ${shot.width}w`}
      sizes={sizes}
      width={shot.width}
      height={shot.height}
      alt={shot.alt}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : "auto"}
      decoding="async"
    />
  )
}

/** A light browser window: dots, the address of the page being shown and the screenshot underneath. */
export function Screen({ path, ratio, children }: { path: string; ratio?: string; children: ReactNode }) {
  return (
    <div className={styles.screen}>
      <div className={styles.chrome} aria-hidden="true">
        <span className={styles.dots}>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.address}>
          <Lock size={11} strokeWidth={2.5} />
          uxgram.com.br{path === "/" ? "" : path}
        </span>
        <span />
      </div>
      <div className={styles.screenView} style={ratio ? ({ "--ratio": ratio } as CSSProperties) : undefined}>
        {children}
      </div>
    </div>
  )
}
