import { readJson, writeJsonAtomic } from './paths'
import { join } from 'node:path'
import { dataDir } from './paths'

export interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

const file = (): string => join(dataDir(), 'window-state.json')

export function loadWindowState(): WindowState {
  const saved = readJson<Partial<WindowState>>(file(), {})
  return {
    width: Math.max(900, saved.width ?? 1280),
    height: Math.max(600, saved.height ?? 820),
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    maximized: Boolean(saved.maximized)
  }
}

export function saveWindowState(state: WindowState): void {
  writeJsonAtomic(file(), state)
}
