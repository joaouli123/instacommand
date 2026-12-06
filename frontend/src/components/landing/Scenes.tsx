"use client"

import { useEffect, useRef, useState, type CSSProperties } from "react"
import { Check } from "lucide-react"
import { Screen, ShotImage, type Shot } from "./Screen"
import styles from "./landing.module.css"

export type SceneData = {
  id: string
  label: string
  title: string
  body: string
  points: string[]
  shot: Shot
}

/**
 * The feature tour. On wide screens the text scrolls on the left while a sticky browser window on the right cuts
 * from one real screen of the product to the next; on narrow screens each screenshot sits under its own text.
 * The text is rendered on the server: without JavaScript every scene is simply fully visible.
 */
export function Scenes({ scenes, caption }: { scenes: SceneData[]; caption: string }) {
  const [active, setActive] = useState(0)
  const [ready, setReady] = useState(false)
  const articles = useRef<(HTMLElement | null)[]>([])

  useEffect(() => {
    setReady(true)
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.index))
        }
      },
      // a scene is "on stage" while it crosses the middle of the viewport
      { rootMargin: "-45% 0px -45% 0px" },
    )
    for (const el of articles.current) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [])

  function goTo(index: number) {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    articles.current[index]?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" })
  }

  return (
    <div className={styles.scenes} data-ready={ready ? "" : undefined}>
      <div>
        {scenes.map((scene, i) => (
          <article
            key={scene.id}
            id={`cena-${scene.id}`}
            ref={(el) => {
              articles.current[i] = el
            }}
            data-index={i}
            data-active={i === active ? "" : undefined}
            className={styles.scene}
            aria-labelledby={`cena-${scene.id}-titulo`}
          >
            <p className={styles.sceneLabel}>{scene.label}</p>
            <h3 id={`cena-${scene.id}-titulo`} className={styles.sceneTitle}>
              {scene.title}
            </h3>
            <p className={styles.sceneBody}>{scene.body}</p>
            <ul className={styles.points}>
              {scene.points.map((point) => (
                <li key={point}>
                  <Check size={16} strokeWidth={2.5} aria-hidden="true" />
                  {point}
                </li>
              ))}
            </ul>
            <div className={styles.sceneInline}>
              <Screen path={scene.shot.path} ratio={`${scene.shot.width} / ${scene.shot.height}`}>
                <ShotImage shot={scene.shot} sizes="(min-width: 1024px) 1px, calc(100vw - 48px)" />
              </Screen>
            </div>
          </article>
        ))}
        <p className={styles.inlineCaption}>{caption}</p>
      </div>

      <div className={styles.stageColumn}>
        <div className={styles.stage}>
          <ol className={styles.reel} aria-label="Ir para a cena">
            {scenes.map((scene, i) => (
              <li key={scene.id}>
                <button type="button" aria-current={i === active ? "step" : undefined} onClick={() => goTo(i)}>
                  {scene.label}
                </button>
              </li>
            ))}
          </ol>
          <Screen path={scenes[active].shot.path}>
            {scenes.map((scene, i) => (
              <div
                key={scene.id}
                className={styles.shot}
                data-active={i === active ? "" : undefined}
                aria-hidden={i === active ? undefined : true}
                style={scene.shot.focus ? ({ "--focus": scene.shot.focus } as CSSProperties) : undefined}
              >
                <ShotImage shot={scene.shot} sizes="(min-width: 1024px) 64vw, 1px" />
              </div>
            ))}
          </Screen>
          <p className={styles.stageCaption}>{caption}</p>
        </div>
      </div>
    </div>
  )
}
