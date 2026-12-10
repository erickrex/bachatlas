// Shared helpers for the browser smoke test (task 20).
//
// The production build serves the real graph, which is empty until an
// instructor reviews the catalog. To exercise the full workflow the smoke
// test answers the graph request with the committed SYNTHETIC fixture
// (tests/fixtures/browser/graph.json, placeholder reviewer, every title
// marked "(synthetic fixture)"). The tests assert those synthetic labels are
// on screen, so fixture data is never presented as reviewed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

const FIXTURE_FILE = fileURLToPath(new URL('../tests/fixtures/browser/graph.json', import.meta.url));
export const FIXTURE_GRAPH = readFileSync(FIXTURE_FILE, 'utf8');

interface FixtureGraph {
  catalog_hash: string;
  counts: { moves: number; states: number; can_follow: number };
  load: { label: string };
}
export const FIXTURE: FixtureGraph = JSON.parse(FIXTURE_GRAPH) as FixtureGraph;

/** Answer the page's graph.json request with the synthetic fixture. */
export async function useFixtureGraph(page: Page): Promise<void> {
  await page.route('**/data/graph.json', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: FIXTURE_GRAPH }),
  );
}

/** Wait until the worker loaded the graph and every check passed. */
export async function expectReady(page: Page): Promise<void> {
  await expect(page.locator('main.shell')).toHaveAttribute('data-graph-state', 'ready', { timeout: 30_000 });
}

/** The proven-choices check finished and the setup bar is offered. */
export async function expectSetupBar(page: Page): Promise<void> {
  await expect(page.getByRole('form', { name: 'Routine setup' })).toBeVisible({ timeout: 30_000 });
}

/** axe over WCAG 2.x A and AA rules; fails on serious or critical violations, colour contrast included. */
export async function expectNoSeriousA11yViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = serious.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target.join(' '), summary: n.failureSummary })),
  }));
  expect(summary, `${label}: serious or critical axe violations`).toEqual([]);
  // The contrast rule must have run, not been skipped.
  const ran = [...results.passes, ...results.violations, ...results.incomplete].some((r) => r.id === 'color-contrast');
  expect(ran, `${label}: axe colour-contrast rule ran`).toBe(true);
}

/** Whether the focused element draws a visible focus indicator. */
export async function expectVisibleFocus(page: Page, what: string): Promise<void> {
  const style = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60),
      outlineStyle: cs.outlineStyle,
      outlineWidth: parseFloat(cs.outlineWidth),
      focusVisible: el.matches(':focus-visible'),
    };
  });
  expect(style, `${what}: something is focused`).not.toBeNull();
  expect(style!.focusVisible, `${what}: ${style!.tag} "${style!.text}" matches :focus-visible`).toBe(true);
  expect(style!.outlineStyle, `${what}: ${style!.tag} "${style!.text}" outline style`).not.toBe('none');
  expect(style!.outlineWidth, `${what}: ${style!.tag} "${style!.text}" outline width`).toBeGreaterThan(0);
}

/**
 * Press Tab until `target` has focus, checking the focus indicator on every
 * control passed on the way. Fails after `max` presses.
 *
 * WebKit follows Safari: by default Tab moves only between text fields, and
 * Option+Tab moves between every control, so WebKit presses Alt+Tab.
 */
export async function tabTo(page: Page, target: Locator, what: string, max = 80): Promise<void> {
  const key = page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    await expectVisibleFocus(page, `${what} (${key} ${i + 1})`);
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`${what}: not reached after ${max} ${key} presses`);
}

/** The `<audio>` element's clock, in excerpt seconds. */
export const audioTime = (page: Page): Promise<number> =>
  page.locator('.player audio').evaluate((el) => (el as HTMLAudioElement).currentTime);
