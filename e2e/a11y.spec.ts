// Accessibility pass (plan §11; task 20; R9.2): axe on the main views, and the
// whole workflow with the keyboard alone, with a visible focus indicator on
// every control that receives focus.
//
// axe fails the test on serious or critical violations of the WCAG 2.x A and
// AA rules, colour contrast included. Automated checks do not replace a
// manual test with assistive technology.
import { expect, test } from '@playwright/test';
import { expectNoSeriousA11yViolations, expectReady, expectSetupBar, expectVisibleFocus, tabTo, useFixtureGraph } from './support';

const ROUTINE_HASH = '#song=eleven-bachata&level=1&start=S_SYNTH_OPEN&blocks=8&seed=1';

test('axe: the production reviewed view and Relate Graph tab', async ({ page }) => {
  await page.goto('./#song=eleven-bachata&level=0&start=S_OPEN_TWO&blocks=4&seed=1429128013');
  await expectReady(page);
  await expect(page.locator('.timeline .step')).toHaveCount(4);
  await expect(page.locator('.detail .bridge-card')).toBeVisible();
  await expectNoSeriousA11yViolations(page, 'production routine view');

  await page.getByRole('tab', { name: 'Relate Graph' }).click();
  await expect(page.locator('.graph-view')).toBeVisible();
  await expectNoSeriousA11yViolations(page, 'production Relate Graph view');
});

test('axe: a failed load with Retry', async ({ page }) => {
  await page.context().route('**/relate/relate_bg.wasm', (route) => route.abort('failed'));
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 30_000 });
  await expectNoSeriousA11yViolations(page, 'failed load');
});

test.describe('with the synthetic fixture graph', () => {
  test.beforeEach(async ({ page }) => {
    await useFixtureGraph(page);
  });

  test('axe: the setup bar, the routine with its detail and queries open, and the replace list', async ({ page }) => {
    await page.goto('./#seed=1');
    await expectReady(page);
    await expectSetupBar(page);
    await expectNoSeriousA11yViolations(page, 'setup bar');

    await page.goto(`./${ROUTINE_HASH}`);
    await expectReady(page);
    await page.locator('.step[data-step="5"]').click();
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '5');
    await expect(page.locator('.detail .bridge-card')).toBeVisible();
    await expect(page.locator('.detail .replace')).toHaveAttribute('data-state', 'offered');
    // Open every query trace so its statement and parameters are checked too.
    for (const summary of await page.locator('.detail details.trace > summary').all()) await summary.click();
    await expect(page.locator('.detail details.trace:not([open])')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page, 'routine with detail and queries open');

    await page.locator('.detail .replace-toggle').click();
    await expect(page.locator('#replace-list .alternative')).toHaveCount(1);
    await expectNoSeriousA11yViolations(page, 'replace list');

    await page.locator('#replace-list .use-move').click();
    await expect(page.locator('.replace-status')).toContainText('both neighboring connections verified');
    await expectNoSeriousA11yViolations(page, 'after a replacement');

    await page.locator('.step[data-step="1"]').click();
    await expect(page.locator('.detail .replace')).toHaveAttribute('data-state', 'none');
    await expectNoSeriousA11yViolations(page, 'replace disabled with a reason');
  });

  test('keyboard only: generate, select a step, expand its query and replace it', async ({ page }) => {
    // Level, start and seed come from the link; the length is changed with the keyboard below.
    await page.goto('./#level=1&start=S_SYNTH_OPEN&blocks=4&seed=1');
    await expectReady(page);
    await expectSetupBar(page);

    // Length: type-ahead on the focused select, which never opens a popup.
    const length = page.getByLabel('Length');
    await tabTo(page, length, 'length');
    await expect(length).toHaveValue('4');
    await page.keyboard.press('8');
    await expect(length).toHaveValue('8');
    await expect(page.getByLabel('Level')).toHaveValue('1');
    await expect(page.getByLabel('Start hold')).toHaveValue('S_SYNTH_OPEN');

    // Build routine with Enter.
    await tabTo(page, page.getByRole('button', { name: 'Build routine' }), 'Build routine');
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline .step')).toHaveCount(7);

    // Select step 6 (the inside turn) from the timeline.
    const step = page.locator('.step[data-step="5"]');
    await tabTo(page, step, 'step 6');
    await page.keyboard.press('Enter');
    await expect(step).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '5');

    // Expand the query behind the connection into the step.
    const trace = page.locator('.detail .bridge-item[data-direction="in"] details.trace');
    await tabTo(page, trace.locator('summary'), 'query summary');
    await page.keyboard.press('Enter');
    await expect(trace).toHaveAttribute('open', '');
    await expect(trace.locator('.trace-id')).toBeVisible();
    await expect(trace.locator('.trace-statement')).toBeVisible();
    // The statement and parameters scroll sideways, so they take focus too.
    await tabTo(page, trace.locator('.trace-statement'), 'query statement');

    // Open the alternatives with Space and use one with Enter.
    const toggle = page.locator('.detail .replace-toggle');
    await expect(page.locator('.detail .replace')).toHaveAttribute('data-state', 'offered');
    await tabTo(page, toggle, 'replace toggle');
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const use = page.locator('#replace-list .use-move').first();
    await tabTo(page, use, 'use this move');
    await page.keyboard.press('Enter');

    // The result is announced, focus moves to the live status bar, and the timeline changed.
    const statusBar = page.locator('.replace-status-bar');
    await expect(page.locator('.replace-status')).toHaveText(
      /^Step 6 swapped from Synthetic inside turn \(synthetic fixture\) to Synthetic open basic \(synthetic fixture\)/,
    );
    await expect(statusBar).toBeFocused();
    await expectVisibleFocus(page, 'replacement result');
    await expect(step).toHaveAttribute('data-move', 'M901');
  });
});
