import { describe, expect, it } from 'vitest'
import { mergeSettings } from '@shared/settings'
import { mergeClientSettings } from '@shared/settings-defaults'

describe('mergeSettings', () => {
  it('keeps valid preferences when one field fails validation', () => {
    const merged = mergeSettings({
      theme: 'dark',
      threading: true,
      signatureTemplates: [{ name: '', text: 'invalid because the name is empty' }]
    })
    expect(merged.theme).toBe('dark')
    expect(merged.threading).toBe(true)
    // The invalid template list is ignored rather than wiping every preference.
    expect(merged.signatureTemplates).toEqual([])
  })

  it('keeps valid signature templates and the default', () => {
    const merged = mergeSettings({
      signatureTemplates: [{ name: 'Work', text: 'Regards,\nAlex' }],
      defaultSignature: 'Work'
    })
    expect(merged.signatureTemplates).toEqual([{ name: 'Work', text: 'Regards,\nAlex' }])
    expect(merged.defaultSignature).toBe('Work')
  })

  it('enables the background badge by default while keeping audio opt-in', () => {
    const merged = mergeSettings({})
    expect(merged.newMailBadge).toBe(true)
    expect(merged.newMailSound).toBe(false)
    expect(mergeSettings({ newMailSound: true }).newMailSound).toBe(true)
  })
})

describe('mergeClientSettings', () => {
  it('merges already-validated main-process settings without the zod schema', async () => {
    const merged = mergeClientSettings({
      theme: 'dark',
      newMailBadge: false,
      signatureTemplates: [{ name: 'Work', text: 'Regards' }]
    })
    expect(merged.theme).toBe('dark')
    expect(merged.newMailBadge).toBe(false)
    expect(merged.signatureTemplates).toEqual([{ name: 'Work', text: 'Regards' }])
    expect(mergeClientSettings(undefined).theme).toBe('system')
  })
})
