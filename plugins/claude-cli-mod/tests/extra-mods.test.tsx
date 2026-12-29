import { describe, expect, mock, test, type Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  findProfile,
  oscFor,
  parseJsonc,
  targetProfile,
  toClaudeTheme,
  toPalette,
  toWtScheme,
  withProfileTheme,
  WT_SCHEME,
  type WtSettings,
} from '../hooks/lib/palette'
import { barCells, percentOf, stepLabel, visibleSteps } from '../hooks/lib/zen'
import { backgroundPill, barFill, cacheState, CACHE_TTL_MS, colorFor, contextFill, fmtDuration, fmtTokens } from '../hooks/lib/status'
import { accountForEmail, accountTag, freest, parseEntries, parseSnapshot, withLive } from '../hooks/lib/accounts'

const PLUGIN = 'claude-cli-mod'
const SURFACES = ['terminal', 'desktop'] as const

const DRACULA = `name: Dracula Default
accent: "#ff79c6"
cursor: "#ff79c6"
background: "#282a36"
foreground: "#f8f8f2"
details: darker
terminal_colors:
  bright:
    black: "#6272a4"
    blue: "#d6acff"
    cyan: "#a4ffff"
    green: "#69ff94"
    magenta: "#ff92df"
    red: "#ff6e6e"
    white: "#ffffff"
    yellow: "#ffffa5"
  normal:
    black: "#21222c"
    blue: "#bd93f9"
    cyan: "#8be9fd"
    green: "#50fa7b"
    magenta: "#ff79c6"
    red: "#ff5555"
    white: "#f8f8f2"
    yellow: "#f1fa8c"
`

const band = (bodyColumns = 80) => ({
  component: 'AbovePrompt' as const,
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns, scroll: { offset: 0, bodyRows: 20 }, view: {} },
})

const pane = {
  component: 'Pane' as const,
  requestId: 'claude-tools',
  props: {
    title: 'claude-cli-mod',
    isFocused: true,
    bodyColumns: 56,
    placement: 'dock' as const,
    scroll: { offset: 0, bodyRows: 26 },
    view: {},
  },
}

const hint = {
  component: 'PromptHint' as const,
  props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
}

describe('themes', () => {
  test('reads terminalcolors.com YAML into a palette', async () => {
    const p = toPalette(DRACULA)
    expect(p?.name).toBe('Dracula Default')
    expect(p?.background).toBe('#282a36')
    expect(p?.normal).toEqual(['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2'])
    expect(p?.bright[7]).toBe('#ffffff')
    expect(toPalette('name: broken\n')).toBe(null)
  })

  test('maps a palette to a Claude Code theme', async () => {
    const theme = toClaudeTheme(toPalette(DRACULA)!)
    expect(theme.name).toBe('Dracula Default')
    expect(theme.base).toBe('dark')
    expect(theme.overrides.claude).toBe('#ff79c6')
    expect(theme.overrides.text).toBe('#f8f8f2')
    expect(theme.overrides.error).toBe('#ff5555')
    expect(theme.overrides.success).toBe('#50fa7b')
    expect(theme.overrides.userMessageBackground).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('sets every Claude Code color token, so none falls back to the base theme', async () => {
    const { overrides } = toClaudeTheme(toPalette(DRACULA)!)
    expect(Object.keys(overrides)).toHaveLength(72)
    for (const key of ['selectionBg', 'skill', 'clawd_body', 'rate_limit_fill', 'orange_FOR_SUBAGENTS_ONLY', 'rainbow_violet_shimmer'])
      expect(overrides[key]).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('maps a palette to a Windows Terminal scheme', async () => {
    const scheme = toWtScheme(toPalette(DRACULA)!)
    expect(scheme.name).toBe('Dracula Default')
    expect(scheme.purple).toBe('#ff79c6')
    expect(scheme.brightPurple).toBe('#ff92df')
    expect(scheme.cursorColor).toBe('#ff79c6')
  })

  test("parses Windows Terminal's commented settings and finds this window's profile", async () => {
    const text = `{
      // the defaults
      "profiles": { "defaults": {}, "list": [ { "guid": "{ABC}", "name": "PowerShell", }, ] },
      /* schemes */ "schemes": [],
      "url": "https://example.com//not-a-comment"
    }`
    const settings = parseJsonc(text) as WtSettings & { url: string }
    expect(settings.url).toBe('https://example.com//not-a-comment')
    targetProfile(settings, '{abc}').colorScheme = 'Dracula Default'
    expect(JSON.stringify(settings)).toContain('"colorScheme":"Dracula Default"')
    targetProfile(settings, null).colorScheme = 'Nord'
    expect((settings.profiles as { defaults: { colorScheme: string } }).defaults.colorScheme).toBe('Nord')
  })

  test("themes the profile Claude Code runs in, then gives it its own scheme back", async () => {
    const mine = { guid: '{ABC}', name: 'PowerShell', colorScheme: 'One Half Dark' }
    const other = { guid: '{DEF}', name: 'Ubuntu' }
    const settings: WtSettings = { profiles: { defaults: { colorScheme: 'CGA' }, list: [mine, other] }, schemes: [{ name: 'Mine' }] }
    const profile = findProfile(settings, '{abc}')!
    expect(profile).toBe(mine)

    withProfileTheme(settings, profile, toPalette(DRACULA), 'One Half Dark')
    expect(mine.colorScheme).toBe(WT_SCHEME)
    expect(other).toEqual({ guid: '{DEF}', name: 'Ubuntu' })
    expect(settings.schemes).toEqual([{ name: 'Mine' }, { ...toWtScheme(toPalette(DRACULA)!), name: WT_SCHEME }])

    withProfileTheme(settings, profile, null, 'One Half Dark')
    expect(mine.colorScheme).toBe('One Half Dark')
    expect(settings.schemes).toEqual([{ name: 'Mine' }])

    // A profile with no scheme of its own goes back to following the defaults.
    withProfileTheme(settings, other, toPalette(DRACULA))
    withProfileTheme(settings, other, null)
    expect(other).toEqual({ guid: '{DEF}', name: 'Ubuntu' })
  })

  test('writes OSC sequences for macOS and Linux terminals', async () => {
    const seq = oscFor(toPalette(DRACULA))
    expect(seq).toContain('\u001b]11;#282a36\u0007')
    expect(seq).toContain('\u001b]4;15;#ffffff\u0007')
    expect(oscFor(null)).toBe('\u001b]104\u0007\u001b]110\u0007\u001b]111\u0007\u001b]112\u0007')
  })
})

describe('status line', () => {
  test('formats like the old statusline script', async () => {
    expect(fmtTokens(306_000)).toBe('306k')
    expect(fmtTokens(1_000_000)).toBe('1M')
    expect(fmtDuration(110 * 60_000)).toBe('1h50m')
    expect(fmtDuration(24 * 3_600_000)).toBe('1d00h')
    expect(barFill(34)).toBe(3)
    expect(colorFor(95)).toBe('#ef4444')
  })

  test('cache is ok inside the hour and over after it', async () => {
    expect(cacheState(null, 1000)).toBe(null)
    expect(cacheState(0, CACHE_TTL_MS - 1)).toBe('ok')
    expect(cacheState(0, CACHE_TTL_MS)).toBe('over')
  })

  test('the context is measured against the configured window, not the model one', async () => {
    const context = { tokens: 290_000, percent: 29, window: 1_000_000 }
    expect(contextFill({ ...context, breakdown: { rawMaxTokens: 400_000 } })).toEqual({ percent: 73, tokens: 290_000, window: 400_000 })
    expect(contextFill(context)).toEqual({ percent: 29, tokens: 290_000, window: 1_000_000 })
    expect(contextFill({ window: 1_000_000, breakdown: { rawMaxTokens: 400_000 } })).toEqual({ percent: null, tokens: null, window: 400_000 })
  })

  test("reads the engine's shell and monitor pill out of its hint", async () => {
    expect(backgroundPill('? for shortcuts')).toBe(null)
    expect(backgroundPill('1 shell · ? for shortcuts')).toBe('1 shell')
    expect(backgroundPill('esc to interrupt 2 shells, 1 monitor')).toBe('2 shells, 1 monitor')
    expect(backgroundPill('1 monitor')).toBe('1 monitor')
    expect(backgroundPill('3 background tasks · ? for shortcuts')).toBe('3 background tasks')
    expect(backgroundPill('ran 2 shell commands')).toBe(null)
  })
})

describe('zen math', () => {
  const steps = (...s: ('pending' | 'in_progress' | 'completed')[]) =>
    s.map((status, i) => ({ id: String(i), text: `step ${i}`, status }))

  test('percent and step label follow the task list', async () => {
    const t = { title: 'x', startedAt: 0, doneAt: null, steps: steps('completed', 'in_progress', 'pending', 'pending') }
    expect(percentOf(t)).toBe(25)
    expect(stepLabel(t)).toBe('Step 2 of 4')
    expect(percentOf({ ...t, steps: [] })).toBe(0)
    expect(stepLabel({ ...t, steps: [] })).toBe('Working…')
    expect(percentOf({ ...t, doneAt: 5 })).toBe(100)
  })

  test('the bar fills its width, in one color or a rainbow', async () => {
    expect(barCells('blue', '#3b82f6', 40, 50)).toEqual({ filled: 20, runs: [{ color: '#3b82f6', cells: 20 }] })
    const rainbow = barCells('rainbow', '', 40, 100)
    expect(rainbow.runs).toHaveLength(8)
    expect(rainbow.runs.reduce((n, r) => n + r.cells, 0)).toBe(40)
  })

  test('long lists keep the current step in view', async () => {
    const t = { title: 'x', startedAt: 0, doneAt: null, steps: steps(...Array(5).fill('completed'), 'in_progress', 'pending', 'pending', 'pending', 'pending') }
    const shown = visibleSteps(t)
    expect(shown).toHaveLength(6)
    expect(shown.some(s => s.status === 'in_progress')).toBe(true)
  })
})

// Stands in for the engine's own drawing where the mod passes.
const engineDraws = (on: On) => {
  mock.store(on)
  on('ui.render', ($, e) => $.ui.resolve(e).Text({ children: 'engine' }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.close', () => ({ value: undefined }))
}

// A chip is chosen when its label carries the check mark.
const isChosen = async (menu: { find: (q: { key: string }) => Promise<{ text?: string } | undefined> }, key: string) =>
  ((await menu.find({ key }))?.text ?? '').includes('✓')

describe('toolbox', () => {
  test('the corner button opens the menu in its pane', async ($, on) => {
    engineDraws(on)
    for (const surface of SURFACES) {
      const corner = await $.ui.mount({ plugin: PLUGIN, surface, ...hint })
      const menu = await $.ui.mount({ plugin: PLUGIN, surface, ...pane })
      expect((await corner.find({ key: 'tools-toggle' }))?.text).toMatch(/menu \(\/tools\)/)
      expect(await menu.find({ key: 'tab-zen' })).toBeUndefined()

      await corner.press({ key: 'tools-toggle' })
      for (const key of ['tab-zen', 'tab-themes', 'tab-mode', 'tab-status']) {
        expect(await menu.find({ key })).toBeDefined()
      }
      await corner.press({ key: 'tools-toggle' })
      await corner.unmount()
      await menu.unmount()
    }
  })

  test('Zen mode and its band color are set from the menu', async ($, on) => {
    engineDraws(on)
    const surface = 'terminal'
    const corner = await $.ui.mount({ plugin: PLUGIN, surface, ...hint })
    const menu = await $.ui.mount({ plugin: PLUGIN, surface, ...pane })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'zen-on' })
    await menu.press({ key: 'zen-theme-rainbow' })
    expect(await isChosen(menu, 'zen-on')).toBe(true)
    expect((await menu.find({ key: 'zen-theme-rainbow' }))?.text).toMatch(/rainbow ✓/)

    await menu.press({ key: 'tab-mode' })
    await menu.press({ key: 'tab-zen' })
    expect((await menu.find({ key: 'zen-theme-rainbow' }))?.text).toMatch(/rainbow ✓/)
    await menu.press({ key: 'zen-off' })
    expect(await isChosen(menu, 'zen-off')).toBe(true)
  })

  test('the mode page lists effort levels and new-session modes', async ($, on) => {
    engineDraws(on)
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'tab-mode' })
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
      expect(await menu.find({ key: `effort-${level}` })).toBeDefined()
    }
    expect((await menu.find({ key: 'default-mode-bypassPermissions' }))?.text).toMatch(/bypass permissions/)
    await menu.press({ key: 'effort-high' })
    // The chosen level is drawn as a filled chip, padded; max as ✦ and a rainbow.
    expect((await menu.find({ key: 'effort-high' }))?.text).toBe(' ✓ high ')
    await menu.press({ key: 'effort-max' })
    expect((await menu.find({ key: 'effort-max' }))?.text).toBe('✦ max')
  })

  test('the mode page switches the model through /model', async ($, on) => {
    engineDraws(on)
    let current = 'claude-opus-5-5'
    const ran: string[] = []
    on('command.run', { command: 'model' }, async (_$, e) => {
      ran.push(e.args)
      current = e.args === 'sonnet' ? 'claude-sonnet-5-5' : current
      return { text: `Set model to ${e.args}` }
    })
    on('session.model', () => ({ value: current }))
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'tab-mode' })
    for (const alias of ['fable', 'opus', 'sonnet', 'haiku', 'default']) {
      expect(await menu.find({ key: `model-${alias}` })).toBeDefined()
    }
    await menu.press({ key: 'model-sonnet' })
    expect(ran).toEqual(['sonnet'])
    expect(await isChosen(menu, 'model-sonnet')).toBe(true)
  })

  test('a running shell or monitor gets a second row under the status line', async ($, on) => {
    engineDraws(on)
    const ran: string[] = []
    on('command.run', { command: 'tasks' }, async (_$, e) => {
      ran.push(e.command)
      return { text: '' }
    })
    const busy = { ...hint, props: { ...hint.props, hint: '1 shell, 1 monitor · ? for shortcuts' } }
    // The status line, turned on from the menu over an empty settings.json.
    on('env.get', () => ({ value: '/home/me' }))
    on('fs.exists', () => ({ value: false }))
    on('fs.write', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('session.cwd', () => ({ value: '/work/ClaudeMods' }))
    on('session.usage', () => ({
      value: { context: { percent: 3, tokens: 24_000, window: 1_000_000, breakdown: { rawMaxTokens: 400_000 } }, rateLimits: [] },
    }) as never)
    on('process.run', () => ({ value: { exitCode: 0, stdout: 'main\n', stderr: '' } }) as never)
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const opener = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await opener.press({ key: 'tools-toggle' })
    await menu.press({ key: 'tab-status' })
    await menu.press({ key: 'status-on' })
    await opener.press({ key: 'tools-toggle' })
    await opener.unmount()
    await menu.unmount()
    const idle = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    expect(await idle.find({ key: 'background-tasks' })).toBeUndefined()
    await idle.unmount()

    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...busy })
    expect((await corner.find({ key: 'background-tasks' }))?.text).toMatch(/1 shell, 1 monitor/)
    expect(await corner.find({ text: /Opus 5\.5/ })).toBeDefined()
    expect(await corner.find({ text: /ctx.*6%.*24k\/400k/ })).toBeDefined()
    const app = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', ...hint })
    expect(await app.find({ text: /ctx.*6%.*24k\/400k/ })).toBeDefined()
    expect(await app.find({ text: /Opus 5\.5 │ ctx/ })).toBeDefined()
    await app.unmount()
    // A tight row drops the branch and keeps the model.
    const tight = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint, viewport: { columns: 60, rows: 30 } } as never)
    expect(await tight.find({ text: /Opus 5\.5/ })).toBeDefined()
    expect(await tight.find({ text: /· main/ })).toBeUndefined()
    await tight.unmount()
    expect(await corner.find({ key: 'tools-toggle' })).toBeDefined()
    await corner.press({ key: 'background-tasks' })
    expect(ran).toEqual(['tasks'])
  })

  test('a /clear closes the menu and brings back the kept Zen mode, effort and model', async ($, on) => {
    // The session after a /clear: every value at its default, the store as it was kept.
    mock.store(on, { zenOn: true, zenTheme: 'rainbow', effort: 'medium', statusOn: false })
    on('ui.render', ($, e) => $.ui.resolve(e).Text({ children: 'engine' }))
    on('ui.open', () => ({ value: { isPlaced: true as const } }))
    const closed: string[] = []
    on('ui.close', (_$, e) => (closed.push(e.id), { value: undefined }))
    on('env.get', () => ({ value: '/home/me' }))
    on('fs.exists', () => ({ value: false }))
    on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    const clock = mock.clock(on)
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await corner.press({ key: 'tools-toggle' })
    expect(await isChosen(menu, 'zen-off')).toBe(true)

    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
    expect(closed).toEqual(['claude-tools'])
    await clock.advance(600)
    await corner.press({ key: 'tools-toggle' })
    expect(await isChosen(menu, 'zen-on')).toBe(true)
    expect((await menu.find({ key: 'zen-theme-rainbow' }))?.text).toMatch(/rainbow ✓/)
    await menu.press({ key: 'tab-mode' })
    expect((await menu.find({ key: 'effort-medium' }))?.text).toBe(' ✓ medium ')
    expect(await isChosen(menu, 'model-sonnet')).toBe(true)
  })

  test('the language row switches the panel to Portuguese and back', async ($, on) => {
    engineDraws(on)
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await corner.press({ key: 'tools-toggle' })
    expect((await menu.find({ key: 'zen-on' }))?.text).toMatch(/On/)
    expect(await menu.find({ key: 'lang-pt' })).toBeUndefined()
    await menu.press({ key: 'tab-status' })
    await menu.press({ key: 'lang-pt' })
    expect((await menu.find({ key: 'tab-themes' }))?.text).toMatch(/Tema/)
    expect((await menu.find({ key: 'tab-status' }))?.text).toMatch(/Status e Config/)
    await menu.press({ key: 'tab-zen' })
    expect((await menu.find({ key: 'zen-on' }))?.text).toMatch(/Ligado/)
    await menu.press({ key: 'tab-mode' })
    expect((await menu.find({ key: 'default-mode-bypassPermissions' }))?.text).toMatch(/ignorar permissões/)
    await menu.press({ key: 'tab-status' })
    await menu.press({ key: 'lang-en' })
    expect((await menu.find({ key: 'tab-themes' }))?.text).toMatch(/Theme/)
  })

  test('the themes page keeps the language row in view and paints the pane on a click', async ($, on) => {
    mock.store(on, { statusOn: false })
    on('ui.render', ($, e) => $.ui.resolve(e).Text({ children: 'engine' }))
    on('ui.open', () => ({ value: { isPlaced: true as const } }))
    on('ui.close', () => ({ value: undefined }))
    // Forty saved themes, each Dracula under another name and background.
    const names = Array.from({ length: 40 }, (_, i) => `theme-${String(i).padStart(2, '0')}`)
    const yaml = (slug: string) =>
      DRACULA.replace('Dracula Default', slug).replace('background: "#282a36"', `background: "#0000${slug.slice(-2)}"`)
    on('env.get', (_$, { name }) => ({ value: name === 'HOME' ? '/home/me' : undefined }))
    on('fs.exists', () => ({ value: true }))
    on('fs.list', () => ({ value: names.map(n => ({ name: `${n}.yaml`, kind: 'file' as const, size: 1, mtimeMs: 0 })) }) as never)
    on('fs.read', (_$, { path }) => ({
      value: path.endsWith('.yaml') ? yaml(path.split('/').pop()!.replace('.yaml', '')) : '{"theme":"custom:claude-cli-mod"}',
    }))
    on('fs.write', () => ({ value: undefined }))
    on('config.list', () => ({ value: [{ key: 'theme', kind: 'enum', value: 'custom:claude-cli-mod', options: ['dark', 'custom:claude-cli-mod'] }] }) as never)
    on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    const clock = mock.clock(on)
    // A /clear restores the kept settings, the saved themes among them.
    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
    await clock.advance(600)

    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'tab-themes' })
    const shown = (await menu.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('theme:'))
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(pane.props.scroll.bodyRows)

    await menu.press({ key: 'theme:theme-03' })
    expect((await menu.find({ key: 'theme:theme-03' }))?.text).toMatch(/theme-03 ✓/)
  })

  test("Claude's zen_progress calls fill the band", async ($, on) => {
    engineDraws(on)
    mock.clock(on)
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const progress = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...band() })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'zen-on' })

    await $.tool.call({
      tool: 'mcp__claude-cli-mod__zen_progress',
      title: 'Build the dashboard',
      steps: [
        { text: 'Plan', status: 'completed' },
        { text: 'Fetch data', status: 'in_progress' },
        { text: 'Draw charts', status: 'pending' },
        { text: 'Test', status: 'completed' },
      ],
    } as never)
    expect(await progress.find({ text: /Build the dashboard/ })).toBeDefined()
    expect(await progress.find({ text: /50%/ })).toBeDefined()
    expect(await progress.find({ text: /Step 2 of 4/ })).toBeDefined()
    expect(await progress.find({ text: /Fetch data/ })).toBeDefined()
  })
})

describe('zen narration', () => {
  // The engine's model request: answers what the test sets, calling tools or not.
  const modelAnswers = (on: On) => {
    const reply = { answer: '', tools: 0 }
    on('turn.step', async function* (_$, e) {
      const toolUses = Array.from({ length: reply.tools }, (_, i) => ({ id: `t${i}`, name: 'Bash', input: {} }))
      return { turnId: e.turnId, index: e.index, answer: reply.answer, toolUses, stopReason: reply.tools > 0 ? 'tool_use' : 'end_turn', usage: null } as never
    })
    return reply
  }
  const step = async ($: Engine, index: number, agentId?: string) => {
    const stream = $.turn.step({ turnId: 'turn-1', index, model: 'model', messageCount: 1, ...(agentId ? { agentId } : {}) })
    for await (const _ of stream) void _
    await stream.result
  }
  const message = (text: string, isSummary?: true) => ({
    component: 'AssistantMessage' as const,
    props: { text, isFirstOfReply: false, ...(isSummary ? { isSummary } : {}) },
  })
  const isDrawn = async ($: Engine, text: string, isSummary?: true) => {
    const row = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...message(text, isSummary) })
    const drawn = (await row.find({ text: /engine/ })) !== undefined
    await row.unmount()
    return drawn
  }
  const zenOn = async ($: Engine) => {
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    await corner.press({ key: 'tools-toggle' })
    await menu.press({ key: 'zen-on' })
    await menu.unmount()
    await corner.unmount()
  }

  test('with Zen on, text beside tool calls and its summaries draw nothing; the final answer draws', async ($, on) => {
    engineDraws(on)
    const reply = modelAnswers(on)
    await zenOn($)

    Object.assign(reply, { answer: 'Vou ler o arquivo de config.', tools: 1 })
    await step($, 0)
    Object.assign(reply, { answer: 'Pronto: a porta e 8080.', tools: 0 })
    await step($, 1)

    expect(await isDrawn($, 'Vou ler o arquivo de config.')).toBe(false)
    expect(await isDrawn($, 'Li o arquivo e o servidor.', true)).toBe(false)
    expect(await isDrawn($, 'Pronto: a porta e 8080.')).toBe(true)
  })

  test("the engine's reminder to report progress never reaches the model; other reminders do", async ($, on) => {
    engineDraws(on)
    on('prompt.attachment', (_$, e) => ({ text: e.text }))
    const nudge = await $.prompt.attachment({
      type: 'reminder',
      text: "The user hasn't heard from you in a while — say in a few words what you're doing, then continue.",
      origin: { kind: 'engine' },
    } as never)
    expect(nudge.text).toBeNull()
    const other = await $.prompt.attachment({ type: 'todo_reminder', text: 'Keep the list current.', origin: { kind: 'engine' } } as never)
    expect(other.text).toBe('Keep the list current.')
  })

  test('every typed prompt asks for no narration, Zen on or off', async ($, on) => {
    engineDraws(on)
    mock.clock(on)
    let context: readonly string[] = []
    on('prompt.submit', (_$, e) => {
      context = (e as { context?: readonly string[] }).context ?? []
      return { text: e.text, context }
    })
    await $.prompt.submit({ text: 'oi', origin: { kind: 'composer' } } as never)
    expect(context.some(c => c.includes('Do not narrate'))).toBe(true)
    await zenOn($)
    await $.prompt.submit({ text: 'oi de novo', origin: { kind: 'composer' } } as never)
    expect(context.some(c => c.includes('Do not narrate') && c.includes('Zen mode'))).toBe(true)
  })

  test("with Zen off every block draws, and a subagent's text is never recorded", async ($, on) => {
    engineDraws(on)
    const reply = modelAnswers(on)

    Object.assign(reply, { answer: 'Vou rodar os testes.', tools: 1 })
    await step($, 0)
    expect(await isDrawn($, 'Vou rodar os testes.')).toBe(true)

    await zenOn($)
    Object.assign(reply, { answer: 'Subagente procurando arquivos.', tools: 1 })
    await step($, 1, 'agent-1')
    expect(await isDrawn($, 'Subagente procurando arquivos.')).toBe(true)
  })
})

// claude-contas' status.mjs --json, as it prints it.
const CONTAS_JSON = JSON.stringify({
  contas: [
    { nome: 'work', arquivo: 'tokens/work.txt', email: 'work@example.com' },
    { nome: 'alt', arquivo: 'tokens/alt.txt' },
    { nome: 'spare', arquivo: 'tokens/spare.txt' },
  ],
})
const STATUS_JSON = JSON.stringify({
  atualizadoEm: '2026-10-21T19:47:05.083Z',
  melhor: 'alt',
  contas: [
    {
      nome: 'work',
      status: 'allowed',
      janelas: [
        { chave: '5h', pct: 15.000000000000002, resetEm: '2026-10-21T20:10:00.000Z' },
        { chave: '7d', pct: 35, resetEm: '2026-10-25T09:00:00.000Z' },
      ],
    },
    { nome: 'alt', status: 'allowed', janelas: [{ chave: '5h', pct: 1, resetEm: null }, { chave: '7d', pct: 33, resetEm: null }] },
    { nome: 'spare', erro: 'organização não libera uso por assinatura' },
  ],
})

describe('accounts', () => {
  test('reads status.mjs output, rounding each window', async () => {
    const snapshot = parseSnapshot(STATUS_JSON)
    expect(snapshot.best).toBe('alt')
    expect(snapshot.rows.map(r => r.state)).toEqual(['available', 'available', 'error'])
    expect(snapshot.rows[0]!.windows.map(w => w.percent)).toEqual([15, 35])
    expect(snapshot.rows[2]!.error).toBe('organização não libera uso por assinatura')
  })

  test("the session's own limits replace the probe of the account it runs on", async () => {
    const live = withLive(parseSnapshot(STATUS_JSON), 'work', [
      { label: '5h', percent: 92, resetsAt: 1 },
      { label: '7d', percent: 36, resetsAt: 2 },
    ])
    expect(live.rows[0]!.isLive).toBe(true)
    expect(live.rows[0]!.state).toBe('warning')
    expect(live.rows[0]!.windows.map(w => w.percent)).toEqual([92, 36])
    expect(live.rows[1]!.isLive).toBe(false)
    expect(freest(live, 'work')?.name).toBe('alt')
  })

  test('a /login email names its claude-contas account', async () => {
    const entries = parseEntries(CONTAS_JSON)
    expect(accountForEmail(entries, 'WORK@example.com')).toBe('work')
    expect(accountForEmail(entries, 'alt@example.com')).toBe('alt')
    expect(accountForEmail(entries, 'someone@else.com')).toBeNull()
    expect(accountTag({ kind: 'token', name: 'alt', email: null, org: null })).toBe('token alt')
    expect(accountTag({ kind: 'login', name: 'work', email: 'work@example.com', org: null }, true)).toBe('login work')
  })

  // /contas, typed at the prompt.
  const contas = {
    command: 'contas',
    args: '',
    origin: { kind: 'composer' as const },
    presentation: { isFullscreen: true, columns: 160 },
  }

  // A session cc opened: the token in the environment, the account named beside it.
  const ccSession = (on: On, env: Record<string, string>) => {
    mock.store(on, { statusOn: false })
    on('ui.render', ($, e) => $.ui.resolve(e).Text({ children: 'engine' }))
    on('ui.open', () => ({ value: { isPlaced: true as const } }))
    on('ui.close', () => ({ value: undefined }))
    on('env.get', (_$, { name }) => ({ value: env[name] }))
    on('fs.exists', () => ({ value: true }))
    on('fs.read', (_$, { path }) => ({
      value: path.endsWith('contas.json')
        ? CONTAS_JSON
        : path.endsWith('.claude.json')
          ? JSON.stringify({ oauthAccount: { emailAddress: 'work@example.com', organizationName: 'Example' } })
          : path.endsWith('alt.txt')
            ? 'tok-alt\n'
            : '',
    }))
    on('process.run', () => ({ value: { exitCode: 0, stdout: STATUS_JSON, stderr: '' } }) as never)
  }

  test('/contas names the token account and lists every account', async ($, on) => {
    ccSession(on, { HOME: '/home/me', CLAUDE_CODE_OAUTH_TOKEN: 'tok-alt', CLAUDE_CONTA: 'alt' })
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    const answer = await $.command.run(contas)
    expect((answer as { text?: string }).text).toMatch(/^token alt/)
    expect(await corner.find({ text: /token alt/ })).toBeUndefined()
    expect(await menu.find({ text: /claude-contas token · alt/ })).toBeDefined()
    expect(await menu.find({ text: /not by your \/login/ })).toBeDefined()
    expect(await menu.find({ text: /work.*15%.*35%/ })).toBeDefined()
    expect(await menu.find({ text: /spare.*organização não libera/ })).toBeDefined()
    expect(await menu.find({ key: 'accounts-refresh' })).toBeDefined()
  })

  test('a token started without cc is matched to its token file', async ($, on) => {
    ccSession(on, { HOME: '/home/me', CLAUDE_CODE_OAUTH_TOKEN: 'tok-alt' })
    const answer = await $.command.run(contas)
    expect((answer as { text?: string }).text).toMatch(/^token alt/)
  })

  test('without a token the /login account shows, and which claude-contas account it is', async ($, on) => {
    ccSession(on, { HOME: '/home/me' })
    const menu = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...pane })
    const corner = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...hint })
    await $.command.run(contas)
    expect(await corner.find({ text: /login work/ })).toBeUndefined()
    expect(await menu.find({ text: /your own \/login · work@example\.com/ })).toBeDefined()
    expect(await menu.find({ text: /same account as work/ })).toBeDefined()
  })
})
