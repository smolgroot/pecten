import { useState, type ReactNode } from 'react'
import { boxArtSources } from './featuredGames'

/** The first picture of a game that loads: its box art, then `fallback`, then `placeholder` or else the logo. */
export function GameBoxArt({ name, fallback, alt, className, placeholder }: { name: string; fallback: string; alt: string; className?: string; placeholder?: ReactNode }) {
  const sources = [...boxArtSources(name, import.meta.env.BASE_URL), ...(fallback ? [fallback] : [])]
  const [failed, setFailed] = useState(0)
  if (failed >= sources.length && placeholder) return placeholder
  return <img className={className} src={sources[failed] ?? `${import.meta.env.BASE_URL}logo.png`} alt={alt} onError={() => setFailed((count) => Math.min(count + 1, sources.length))} />
}
