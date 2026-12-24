import { useState } from 'react'
import { boxArtSources } from './featuredGames'

export function GameBoxArt({ name, fallback, alt, className }: { name: string; fallback: string; alt: string; className?: string }) {
  const sources = [...boxArtSources(name, import.meta.env.BASE_URL), fallback || `${import.meta.env.BASE_URL}logo.png`]
  const [failed, setFailed] = useState(0)
  return <img className={className} src={sources[Math.min(failed, sources.length - 1)]} alt={alt} onError={() => setFailed((count) => count + 1)} />
}
