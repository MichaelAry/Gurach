import { expect, test, type Locator, type Page } from '@playwright/test'

type Locale = 'ru' | 'en'
type ThemeMode = 'light' | 'dark'
type ViewportCase = { width: number; height: number; name: string }
type ContrastFailure = { tag: string; text: string; ratio: number; color: string; background: string }

const pagesByLocale: Record<Locale, { heading: string; paths: string[] }> = {
  ru: {
    heading: 'Список треков',
    paths: ['/', '/tracks', '/tracks/000000000000000000000001', '/login', '/upload', '/playlists'],
  },
  en: {
    heading: 'Track list',
    paths: ['/', '/tracks', '/tracks/000000000000000000000001', '/login', '/upload', '/playlists'],
  },
}

const lightPage = 'rgb(232, 231, 225)'
const darkPage = 'rgb(30, 29, 26)'
const lightSurface = 'rgb(240, 239, 233)'
const darkSurface = 'rgb(38, 37, 32)'

async function setPreferences(page: Page, locale: Locale, theme: ThemeMode) {
  await page.context().clearCookies()
  await page.context().addCookies([
    { name: 'NEXT_LOCALE', value: locale, domain: '127.0.0.1', path: '/' },
    { name: 'GURACH_THEME', value: theme, domain: '127.0.0.1', path: '/' },
  ])
}

async function settle(page: Page) {
  await expect(page.locator('h1').first()).toBeVisible()
  if (await page.locator('footer').count()) {
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--player-bar-height') !== '', null, { timeout: 15_000 })
    await page.waitForFunction(() => {
      const controls = Array.from(document.querySelectorAll('main button, main input, main textarea, footer button'))
      return controls.length > 0 && controls.every(element => Object.keys(element).some(key => key.startsWith('__reactFiber$') || key.startsWith('__reactProps$')))
    }, null, { timeout: 15_000 })
    // Controls become enabled after the first client effect; MUI transitions
    // them for 160 ms and WebKit applies streamed styles later than Chromium.
    await page.waitForTimeout(450)
    await page.waitForFunction(() => document.getAnimations().every(animation => {
      const timing = animation.effect?.getComputedTiming()
      return animation.playState !== 'running' || !timing || timing.iterations === Infinity
    }), null, { timeout: 3_000 }).catch(() => null)
  } else {
    await page.waitForTimeout(150)
  }
  await page.evaluate(() => document.fonts.ready)
}

async function waitForReactHydration(page: Page, selector: string) {
  await page.waitForFunction((target) => {
    const element = document.querySelector(target)
    return Boolean(element && Object.keys(element).some(key => key.startsWith('__reactFiber$') || key.startsWith('__reactProps$')))
  }, selector, { timeout: 15_000 })
}

/**
 * Measures visible text against the composited solid background and checks
 * semantic invariants that do not require a real screen reader: accessible
 * names, label references, duplicate IDs, image alternatives and heading order.
 */
async function auditPage(page: Page) {
  return page.evaluate(() => {
    const parse = (css: string) => {
      const match = css.match(/rgba?\(([^)]+)\)/)
      if (!match) return null
      const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1] as const
    }
    const luminance = ([red, green, blue]: readonly number[]) => {
      const channel = (value: number) => {
        const scaled = value / 255
        return scaled <= .04045 ? scaled / 12.92 : ((scaled + .055) / 1.055) ** 2.4
      }
      return .2126 * channel(red) + .7152 * channel(green) + .0722 * channel(blue)
    }
    const composite = (foreground: readonly number[], background: readonly number[]) => {
      const alpha = foreground[3]
      return [
        foreground[0] * alpha + background[0] * (1 - alpha),
        foreground[1] * alpha + background[1] * (1 - alpha),
        foreground[2] * alpha + background[2] * (1 - alpha),
        1,
      ] as const
    }
    const contrast = (first: readonly number[], second: readonly number[]) => {
      const a = luminance(first) + .05
      const b = luminance(second) + .05
      return Math.max(a, b) / Math.min(a, b)
    }
    const visible = (element: Element) => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && box.width > 0 && box.height > 0
    }
    const backgroundOf = (element: Element, startAtParent = false) => {
      const layers: (readonly number[])[] = []
      let node: Element | null = startAtParent ? element.parentElement : element
      while (node) {
        const style = getComputedStyle(node)
        const parsed = parse(style.backgroundColor)
        if (parsed && parsed[3] > 0) layers.push(parsed)
        if (parsed && parsed[3] >= 1) break
        node = node.parentElement
      }
      let background: readonly number[] = [255, 255, 255, 1]
      for (let index = layers.length - 1; index >= 0; index--) background = composite(layers[index], background)
      return background
    }
    const accessibleName = (element: Element) => {
      const aria = element.getAttribute('aria-label')?.trim()
      if (aria) return aria
      const labelledby = element.getAttribute('aria-labelledby')
      if (labelledby) {
        const text = labelledby.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim()
        if (text) return text
      }
      if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
        if (element.labels?.length) return [...element.labels].map(label => label.textContent?.trim() ?? '').join(' ').trim()
        if (element.getAttribute('placeholder')?.trim()) return element.getAttribute('placeholder')!.trim()
      }
      const text = element.textContent?.trim()
      if (text) return text
      const image = element.querySelector('img[alt]')
      if (image?.getAttribute('alt')?.trim()) return image.getAttribute('alt')!.trim()
      return element.getAttribute('title')?.trim() ?? ''
    }

    const failures: ContrastFailure[] = []
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('script, style, noscript, svg, [aria-hidden="true"]')) continue
      if (!visible(element)) continue
      if (element.closest('button:disabled, [aria-disabled="true"], input:disabled, select:disabled, textarea:disabled')) continue
      const text = Array.from(element.childNodes).filter(node => node.nodeType === 3).map(node => node.textContent?.trim() ?? '').join(' ').trim()
      if (!text) continue
      const style = getComputedStyle(element)
      const foreground = parse(style.color)
      if (!foreground || foreground[3] === 0) continue
      const background = backgroundOf(element)
      const color = composite(foreground, background)
      const ratio = contrast(color, background)
      const size = parseFloat(style.fontSize)
      const weight = Number(style.fontWeight) || 400
      const minimum = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5
      if (ratio + .02 < minimum) {
        failures.push({
          tag: element.tagName + (element.className ? '.' + String(element.className).split(' ')[0] : ''),
          text: text.slice(0, 60),
          ratio: Math.round(ratio * 100) / 100,
          color: style.color,
          background: `rgb(${background.slice(0, 3).map(Math.round).join(', ')})`,
        })
      }
    }

    const unnamed: string[] = []
    for (const element of Array.from(document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role="button"], [role="slider"], [role="checkbox"], [role="switch"], [role="tab"], [role="dialog"]'))) {
      if (!visible(element) || element.closest('[aria-hidden="true"]')) continue
      if (!accessibleName(element)) unnamed.push(element.outerHTML.slice(0, 140))
    }

    const ids = new Map<string, number>()
    for (const element of Array.from(document.querySelectorAll('[id]'))) ids.set(element.id, (ids.get(element.id) ?? 0) + 1)
    const duplicates = [...ids].filter(([, count]) => count > 1).map(([id]) => id)
    const brokenRefs: string[] = []
    for (const element of Array.from(document.querySelectorAll('[aria-labelledby], [aria-controls], [aria-describedby]'))) {
      for (const attribute of ['aria-labelledby', 'aria-controls', 'aria-describedby']) {
        for (const id of (element.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)) {
          if (!document.getElementById(id)) brokenRefs.push(`${attribute}=${id}`)
        }
      }
    }
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(visible)
      .map(heading => Number(heading.tagName[1]))
    const missingAlt = Array.from(document.querySelectorAll('img:not([alt])')).length
    return {
      lang: document.documentElement.lang,
      theme: document.documentElement.dataset.theme,
      pageBackground: getComputedStyle(document.body).backgroundColor,
      h1: Array.from(document.querySelectorAll('h1')).filter(visible).map(heading => heading.textContent?.trim() ?? ''),
      skippedHeading: headings.some((level, index) => index > 0 && level > headings[index - 1] + 1),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      failures,
      unnamed,
      duplicates,
      brokenRefs,
      missingAlt,
    }
  })
}

async function contrastOf(page: Page, first: string, second: string) {
  return page.evaluate(({ first, second }) => {
    const context = document.createElement('canvas')
    context.width = context.height = 1
    const drawing = context.getContext('2d', { willReadFrequently: true })!
    const parse = (css: string) => {
      const match = css.match(/rgba?\(([^)]+)\)/)
      if (!match) throw new Error(`Unsupported colour: ${css}`)
      return match[1].split(/[,\s/]+/).filter(Boolean).slice(0, 3).map(Number)
    }
    const luminance = (css: string) => {
      const [red, green, blue] = parse(css)
      const channel = (value: number) => {
        const scaled = value / 255
        return scaled <= .04045 ? scaled / 12.92 : ((scaled + .055) / 1.055) ** 2.4
      }
      return .2126 * channel(red) + .7152 * channel(green) + .0722 * channel(blue)
    }
    drawing.fillStyle = '#000'
    const a = luminance(first) + .05
    const b = luminance(second) + .05
    return Math.max(a, b) / Math.min(a, b)
  }, { first, second })
}

async function keyboardUntil(page: Page, predicate: () => boolean, maxTabs = 40) {
  for (let attempt = 0; attempt < maxTabs; attempt++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate(predicate)) return true
  }
  return false
}

async function signIn(page: Page, locale: Locale = 'ru') {
  await page.goto('/login?returnTo=/tracks')
  await page.locator('form').waitFor({ state: 'visible' })
  await waitForReactHydration(page, 'form')
  if (locale === 'ru') {
    await page.getByLabel('Имя пользователя').fill('fixture_user')
    await page.getByLabel('Пароль').fill('fixture password long')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
  } else {
    await page.getByLabel('Username').fill('fixture_user')
    await page.getByLabel('Password').fill('fixture password long')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toBe('/tracks')
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--player-bar-height') !== '', null, { timeout: 15_000 })
}

async function expectAccessibleFocus(page: Page, locator: Locator) {
  await locator.focus()
  // Move focus with the keyboard so focus-visible applies in every engine.
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(locator).toBeFocused()
  const audit = await locator.evaluate((element) => {
    const style = getComputedStyle(element)
    const parse = (css: string) => {
      const match = css.match(/rgba?\(([^)]+)\)/)
      if (!match) return null
      const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1] as const
    }
    const luminance = ([red, green, blue]: readonly number[]) => {
      const channel = (value: number) => {
        const scaled = value / 255
        return scaled <= .04045 ? scaled / 12.92 : ((scaled + .055) / 1.055) ** 2.4
      }
      return .2126 * channel(red) + .7152 * channel(green) + .0722 * channel(blue)
    }
    const composite = (foreground: readonly number[], background: readonly number[]) => {
      const alpha = foreground[3]
      return [
        foreground[0] * alpha + background[0] * (1 - alpha),
        foreground[1] * alpha + background[1] * (1 - alpha),
        foreground[2] * alpha + background[2] * (1 - alpha),
        1,
      ] as const
    }
    const contrast = (first: readonly number[], second: readonly number[]) => {
      const a = luminance(first) + .05
      const b = luminance(second) + .05
      return Math.max(a, b) / Math.min(a, b)
    }
    const layers: (readonly number[])[] = []
    let node: Element | null = element.parentElement
    while (node) {
      const parsed = parse(getComputedStyle(node).backgroundColor)
      if (parsed && parsed[3] > 0) layers.push(parsed)
      if (parsed && parsed[3] >= 1) break
      node = node.parentElement
    }
    let background: readonly number[] = [255, 255, 255, 1]
    for (let index = layers.length - 1; index >= 0; index--) background = composite(layers[index], background)
    const outline = parse(style.outlineColor)
    const ratio = outline ? contrast(composite(outline, background), background) : 0
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
      background: `rgb(${background.slice(0, 3).map(Math.round).join(', ')})`,
      ratio: Math.round(ratio * 100) / 100,
    }
  })
  expect(audit.outlineStyle, JSON.stringify(audit)).toBe('solid')
  expect(audit.outlineWidth, JSON.stringify(audit)).toBeGreaterThanOrEqual(2)
  expect(audit.ratio, JSON.stringify(audit)).toBeGreaterThanOrEqual(3)
}

const viewports: ViewportCase[] = [
  { name: '320', width: 320, height: 568 },
  { name: '390', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 900 },
]

for (const locale of ['ru', 'en'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`PROD-23 matrix ${locale}/${theme} across 320, 390 and desktop`, async ({ page }) => {
      test.setTimeout(120_000)
      await setPreferences(page, locale, theme)
      for (const viewport of viewports) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height })
        for (const path of pagesByLocale[locale].paths) {
          await page.goto(path)
          await settle(page)
          if (path === '/tracks') {
            await expect(page.getByRole('heading', { level: 1, name: pagesByLocale[locale].heading, exact: true })).toBeVisible()
          }
          const audit = await auditPage(page)
          const context = `${locale}/${theme}/${viewport.name}${path}`
          expect(audit.lang, context).toBe(locale)
          expect(audit.theme, context).toBe(theme)
          expect(audit.pageBackground, context).toBe(theme === 'light' ? lightPage : darkPage)
          expect(audit.overflow, `${context} horizontal overflow`).toBe(false)
          expect(audit.h1.length, `${context} h1`).toBe(1)
          expect(audit.skippedHeading, `${context} heading order`).toBe(false)
          expect(audit.failures, `${context} contrast`).toEqual([])
          expect(audit.unnamed, `${context} unnamed controls`).toEqual([])
          expect(audit.duplicates, `${context} duplicate ids`).toEqual([])
          expect(audit.brokenRefs, `${context} broken ARIA references`).toEqual([])
          expect(audit.missingAlt, `${context} images without alt`).toBe(0)
        }
      }
    })
  }
}

test('PROD-23 keyboard: skip link, language, theme and buttons keep visible focus in both themes', async ({ page }) => {
  await setPreferences(page, 'ru', 'light')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/tracks')
  await settle(page)
  await page.keyboard.press('Tab')
  await expect(page.locator('.skip-link')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()
  await expect(page).toHaveURL(/#main-content$/)

  for (const theme of ['light', 'dark'] as const) {
    await setPreferences(page, 'ru', theme)
    await page.goto('/tracks')
    await settle(page)

    const reachedTheme = await keyboardUntil(page, () => {
      const active = document.activeElement
      return active instanceof HTMLButtonElement && /^Включить (тёмную|светлую) тему$/.test(active.getAttribute('aria-label') ?? '')
    })
    expect(reachedTheme).toBe(true)
    const themeButton = page.locator('button[aria-label^="Включить"][aria-label$="тему"]')
    await expectAccessibleFocus(page, themeButton)
    const next = theme === 'light' ? 'dark' : 'light'
    await themeButton.press('Enter')
    await expect(page.locator('html')).toHaveAttribute('data-theme', next)
    await expect(page.getByRole('button', { name: next === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему' })).toBeFocused()
    await expectAccessibleFocus(page, page.getByRole('button', { name: next === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему' }))

    // Keyboard language switching changes all visible copy and keeps focus usable.
    const english = page.getByRole('button', { name: 'English', exact: true })
    await english.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('heading', { level: 1, name: 'Track list', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Русский', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(page.getByRole('heading', { level: 1, name: 'Список треков', exact: true })).toBeVisible()

    const firstNav = page.getByRole('navigation').getByRole('link').first()
    await expectAccessibleFocus(page, firstNav)
  }
})

test('PROD-23 keyboard: mobile menu and queue open, trap focus and restore it without gestures', async ({ page }) => {
  test.setTimeout(90_000)
  await setPreferences(page, 'ru', 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/tracks')
  await settle(page)

  const menuTrigger = page.locator('button[aria-label="Открыть меню"]')
  await menuTrigger.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('dialog', { name: 'Меню' })
  await expect(menu).toBeVisible()
  await expect(menuTrigger).toHaveAttribute('aria-expanded', 'true')
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(menuTrigger).toBeFocused()
  await expect(menuTrigger).toHaveAttribute('aria-expanded', 'false')

  for (const theme of ['light', 'dark'] as const) {
    await setPreferences(page, 'ru', theme)
    await page.goto('/tracks')
    await settle(page)
    const footer = page.getByRole('contentinfo')
    const queueTrigger = footer.locator('button[aria-label^="Открыть очередь"]').first()
    await queueTrigger.focus()
    await page.keyboard.press('Enter')
    const queue = page.getByRole('dialog', { name: 'Очередь воспроизведения' })
    await expect(queue).toBeVisible()
    await expect(queue.getByRole('region', { name: 'Очередь воспроизведения' })).toBeVisible()
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
    for (let tab = 0; tab < 5; tab++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
    }
    await expect(queue.getByRole('button', { name: /^Играть: 1\. Track 1 — Artist 1$/ })).toHaveCount(1)
    await expect(queue.getByRole('button', { name: 'Выше: 1. Track 1 — Artist 1' })).toBeDisabled()
    await expect(queue.getByRole('button', { name: 'Убрать: 1. Track 1 — Artist 1' })).toBeEnabled()
    const playFirst = queue.getByRole('button', { name: /^Играть: 1\. Track 1 — Artist 1$/ })
    await playFirst.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.src)).toMatch(/track-1\.mp3$/)
    await page.keyboard.press('Escape')
    await expect(queue).toBeHidden()
    await expect(queueTrigger).toBeFocused()
  }
})

test('PROD-23 keyboard: fullscreen queue and visible focus over cover artwork', async ({ page }) => {
  await setPreferences(page, 'ru', 'light')
  const coverSvg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#182742"/><circle cx="160" cy="160" r="90" fill="#556476"/><circle cx="160" cy="160" r="40" fill="#8191a4"/><circle cx="160" cy="160" r="16" fill="#e9913c"/></svg>')
  await page.route('**/api/queue', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    for (const entry of body.entries ?? []) if (entry.track?.name === 'Track 1') entry.track.picture = `data:image/svg+xml,${coverSvg}`
    await route.fulfill({ response, json: body })
  })
  await signIn(page)
  await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect(page).toHaveURL(/\/player\?returnTo=/, { timeout: 30_000 })
  const player = page.locator('.fullscreen-player')
  await expect(player).toHaveAttribute('data-artwork-theme', 'cover')
  await expect(page.getByRole('heading', { level: 2, name: 'Track 1', exact: true })).toBeVisible()
  await page.waitForTimeout(700)

  const collapse = page.locator('.fullscreen-player a[aria-label="Свернуть плеер"]')
  const openQueue = page.locator('.fullscreen-player button[aria-label^="Открыть очередь"]').first()
  await page.keyboard.press('Tab')
  await expect(collapse).toBeFocused()
  await expectAccessibleFocus(page, collapse)
  await openQueue.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(openQueue).toBeFocused()
  await expectAccessibleFocus(page, openQueue)
  await page.keyboard.press('Enter')
  const queue = page.getByRole('dialog', { name: 'Очередь воспроизведения' })
  await expect(queue).toBeVisible()
  await expect(queue.getByRole('region', { name: 'Очередь воспроизведения' })).toBeVisible()
  await expect(queue.getByRole('button', { name: 'Закрыть', exact: true })).toBeVisible()
  await expectAccessibleFocus(page, queue.getByRole('button', { name: 'Закрыть', exact: true }))
  await page.keyboard.press('Escape')
  await expect(queue).toBeHidden()
  await expect(openQueue).toBeFocused()
  await page.getByRole('link', { name: 'Свернуть плеер' }).click()
  await expect(page.getByRole('contentinfo')).toBeVisible()
})

test('PROD-23 reflow at 200% equivalent and reduced motion', async ({ page }) => {
  await setPreferences(page, 'ru', 'light')
  await page.setViewportSize({ width: 640, height: 450 })
  for (const path of ['/tracks', '/tracks/000000000000000000000001', '/login']) {
    await page.goto(path)
    await settle(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${path} reflow overflow`).toBe(true)
    await expect(page.locator('h1').first()).toBeVisible()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/tracks')
  await settle(page)
  await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible()
  const motion = await page.evaluate(() => {
    const player = document.querySelector('.fullscreen-player')!
    const playerStyle = getComputedStyle(player)
    const animation = (selector: string) => getComputedStyle(document.querySelector(selector)!).animationName
    return {
      transitionDuration: playerStyle.transitionDuration.split(',').map(value => value.trim()),
      record: animation('.fullscreen-player-recordLabel'),
      glow: animation('.fullscreen-player-glow'),
    }
  })
  expect(motion.transitionDuration.every(value => value === '0s')).toBe(true)
  expect(motion.record).toBe('none')
  expect(motion.glow).toBe('none')
})

test('PROD-23 simulated conditions: slow search, hidden tab persistence and unavailable audio output', async ({ page }) => {
  test.setTimeout(120_000)
  await setPreferences(page, 'ru', 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/tracks')
  await settle(page)

  // 1. Slow network: delay the search fetch by 800 ms in the browser; this is
  // a synthetic latency probe, not a measurement of a physical network.
  await page.evaluate(() => {
    const state = window as unknown as {
      __prod23OriginalFetch?: typeof fetch
      __prod23SearchStarted?: boolean
    }
    const original = window.fetch
    state.__prod23OriginalFetch = original
    state.__prod23SearchStarted = false
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (new URL(url, location.href).pathname === '/api/tracks/search') {
        state.__prod23SearchStarted = true
        await new Promise(resolve => setTimeout(resolve, 800))
      }
      return original.call(window, input, init)
    }
  })
  const search = page.getByRole('searchbox', { name: 'Поиск по названию или исполнителю' })
  await search.focus()
  await search.fill('Track 121')
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { __prod23SearchStarted?: boolean }).__prod23SearchStarted)), { timeout: 5_000 }).toBe(true)
  const loading = page.getByRole('main').getByRole('status').filter({ hasText: 'Загружаем треки…' })
  await expect(loading).toBeVisible()
  await expect(search).toHaveValue('Track 121')
  await expect(search).toBeFocused()
  const slowAudit = await auditPage(page)
  expect(slowAudit.failures, 'slow search contrast').toEqual([])
  expect(slowAudit.overflow, 'slow search overflow').toBe(false)
  await expect(page.getByRole('main').getByRole('link', { name: 'Track 121', exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(loading).toHaveCount(0)
  await page.evaluate(() => {
    const state = window as unknown as { __prod23OriginalFetch?: typeof fetch }
    if (state.__prod23OriginalFetch) window.fetch = state.__prod23OriginalFetch
  })

  // 2. Tab visibility: hidden persists playback, visible keeps the same state usable.
  await signIn(page)
  await settle(page)
  await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  const audio = page.locator('audio')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.readyState >= 2 && !node.paused)).toBe(true)
  await audio.evaluate((node: HTMLAudioElement) => { node.currentTime = 4 })
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThanOrEqual(3.5)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem('gurach:playback:000000000000000000000001')
    return raw ? JSON.parse(raw) as { version: number; selectedEntryId: string | null; position: number } : null
  })).toMatchObject({ version: 1 })
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gurach:playback:000000000000000000000001') ?? 'null') as { version: number; selectedEntryId: string | null; position: number })
  expect(saved.selectedEntryId).toMatch(/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i)
  expect(saved.position).toBeGreaterThanOrEqual(3.5)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Список треков', exact: true })).toBeVisible()
  await expect(page.getByRole('contentinfo').getByText('Track 1', { exact: true })).toBeVisible()
  await expect(page.locator('.MuiAlert-root[role="alert"]')).toHaveCount(0)

  // 3. Unavailable audio output: reject the first media play() like a missing output device.
  await page.goto('/tracks')
  await settle(page)
  await page.evaluate(() => {
    const proto = HTMLMediaElement.prototype
    const original = proto.play
    let failOnce = true
    proto.play = function (this: HTMLMediaElement) {
      if (failOnce) {
        failOnce = false
        return Promise.reject(new DOMException('Requested audio output device is unavailable (simulated)', 'NotFoundError'))
      }
      return original.call(this)
    }
  })
  await page.getByRole('main').getByRole('button', { name: 'Играть Track 2', exact: true }).click()
  const failure = page.locator('.MuiAlert-root[role="alert"]').filter({ hasText: 'Не удалось запустить аудио' })
  await expect(failure).toBeVisible()
  await expect(page.getByRole('contentinfo').getByText('Track 2', { exact: true })).toBeVisible()
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.paused)).toBe(true)
  const retry = page.getByRole('button', { name: 'Повторить аудио', exact: true })
  await expect(retry).toBeVisible()
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.readyState >= 2 && !node.paused), { timeout: 10_000 }).toBe(true)
  await expect(page.locator('.MuiAlert-root[role="alert"]')).toHaveCount(0)
  await expect(audio).toHaveAttribute('src', /track-2\.mp3$/)
  await expect(page.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
})

const covers = [
  {
    name: 'light-cover',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#e9d7b7"/><circle cx="160" cy="160" r="90" fill="#f8edd8"/><circle cx="160" cy="160" r="40" fill="#b64f30"/></svg>',
    expectedTheme: 'cover',
    expectedTone: { light: 'light', dark: 'dark' },
    record: 'rgb(233, 215, 183)',
  },
  {
    name: 'dark-cover',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#16243b"/><circle cx="160" cy="160" r="90" fill="#314865"/><circle cx="160" cy="160" r="40" fill="#e7963e"/></svg>',
    expectedTheme: 'cover',
    expectedTone: { light: 'dark', dark: 'dark' },
    record: 'rgb(22, 36, 59)',
  },
  {
    name: 'broken-cover',
    svg: null,
    expectedTheme: 'default',
    expectedTone: { light: 'light', dark: 'dark' },
    record: 'rgb(38, 40, 36)',
  },
] as const

for (const appTheme of ['light', 'dark'] as const) {
  test(`PROD-23 palette ${appTheme}: covers, fallback, queue portal and contrast`, async ({ page }) => {
    test.setTimeout(120_000)
    await setPreferences(page, 'ru', appTheme)
    await page.route('**/api/queue', async route => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      const entries = (body.entries ?? []).slice(0, 3)
      entries.forEach((entry: { display: { name: string }; track: { picture: string | null; name: string } }, index: number) => {
        const cover = covers[index]
        entry.track.picture = cover.svg ? `data:image/svg+xml,${encodeURIComponent(cover.svg)}` : 'data:image/png;base64,broken'
        entry.track.name = cover.name
        entry.display.name = cover.name
      })
      await route.fulfill({ response, json: body })
    })
    await signIn(page)
    await page.getByRole('main').getByRole('button', { name: /^Играть / }).first().click()
    await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
    await expect(page).toHaveURL(/\/player\?returnTo=/, { timeout: 30_000 })
    const player = page.locator('.fullscreen-player')
    await expect(player).toHaveAttribute('data-artwork-theme', 'cover')

    const openQueue = page.getByRole('button', { name: /Открыть очередь/ }).first()
    for (const cover of covers) {
      await openQueue.click()
      const queue = page.getByRole('dialog', { name: 'Очередь воспроизведения' })
      await expect(queue).toBeVisible()
      const row = queue.getByRole('button', { name: new RegExp(`^(Играть|Пауза): .*${cover.name}`) }).first()
      await row.click()
      await expect(player.locator('h2')).toHaveText(cover.name)
      await expect(player).toHaveAttribute('data-artwork-theme', cover.expectedTheme)
      await expect(player).toHaveAttribute('data-artwork-tone', cover.expectedTone[appTheme])
      const settled = cover.expectedTheme === 'cover'
        ? { property: '--artwork-record', expected: cover.record }
        : { property: 'background-color', expected: appTheme === 'light' ? 'rgb(250, 247, 239)' : darkPage }
      await expect.poll(async () => page.evaluate(({ property }) => {
        const style = getComputedStyle(document.querySelector('.fullscreen-player')!)
        return property === 'background-color' ? style.backgroundColor : style.getPropertyValue(property).trim()
      }, settled), { timeout: 5_000 }).toBe(settled.expected)
      await page.waitForTimeout(100)

      const palette = await page.evaluate(() => {
        const player = document.querySelector('.fullscreen-player') as HTMLElement
        const style = getComputedStyle(player)
        const paper = document.querySelector('.MuiDrawer-paper') as HTMLElement
        const paperStyle = getComputedStyle(paper)
        return {
          base: style.backgroundColor,
          record: style.getPropertyValue('--artwork-record').trim(),
          accent: style.getPropertyValue('--wae-accent').trim(),
          accentText: style.getPropertyValue('--wae-accentText').trim(),
          secondary: style.getPropertyValue('--wae-textSecondaryStrong').trim(),
          drawerBackground: paperStyle.backgroundColor,
          drawerText: paperStyle.color,
        }
      })
      if (cover.expectedTheme === 'cover') {
        expect(palette.record, `${appTheme} ${cover.name} dominant record colour`).toBe(cover.record)
        expect(await contrastOf(page, palette.accentText, palette.base), `${cover.name} active text`).toBeGreaterThanOrEqual(4.5)
        expect(await contrastOf(page, palette.secondary, palette.base), `${cover.name} secondary text`).toBeGreaterThanOrEqual(4.5)
        expect(await contrastOf(page, palette.accent, palette.base), `${cover.name} control accent`).toBeGreaterThanOrEqual(3)
        expect(palette.drawerBackground, `${cover.name} queue surface follows cover`).not.toBe(appTheme === 'light' ? lightSurface : darkSurface)
      } else {
        expect(palette.base, `${cover.name} fallback uses base page`).toBe(appTheme === 'light' ? 'rgb(250, 247, 239)' : darkPage)
      }
      expect(await contrastOf(page, palette.drawerText, palette.drawerBackground), `${cover.name} queue text`).toBeGreaterThanOrEqual(4.5)
      const audit = await auditPage(page)
      expect(audit.failures, `${appTheme} ${cover.name} rendered contrast`).toEqual([])
      expect(audit.overflow, `${appTheme} ${cover.name} overflow while queue open`).toBe(false)
      await expect(queue.getByRole('button', { name: /^(Играть|Пауза):/ }).first()).toBeVisible()
      await queue.getByRole('button', { name: 'Закрыть', exact: true }).click()
      await expect(queue).toBeHidden()
    }

    // Reduced motion applies the selected artwork without transitions.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(async () => page.evaluate(() => {
      const player = document.querySelector('.fullscreen-player') as HTMLElement
      return getComputedStyle(player).transitionDuration.split(',').every(value => value.trim() === '0s')
    })).toBe(true)
    await page.getByRole('link', { name: 'Свернуть плеер' }).click()
    await expect(page.getByRole('contentinfo')).toBeVisible()
  })
}
