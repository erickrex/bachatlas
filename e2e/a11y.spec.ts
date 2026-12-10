// Accessibility pass (plan §11; task 20; R9.2): axe on the main views, and the
// whole workflow with the keyboard alone, with a visible focus indicator on
// every control that receives focus.
//
// axe fails the test on serious or critical violations of the WCAG 2.x A and
// AA rules, colour contrast included. Automated checks do not replace a
// manual test with assistive technology.
import { expect, test } from '@playwright/test';
import { expectNoSeriousA11yViolations, expectReady, expectSetupBar, expectVisibleFocus, tabTo, useFixtureGraph } from './support';

const ROUTINE_HASH = '#song=elijah-k-bachata&level=1&start=S_SYNTH_OPEN&blocks=8&seed=1';

test('axe: the production empty state', async ({ page }) => {
  await page.goto('./');
  await expectReady(page);
  await expect(page.locator('.empty')).toBeVisible();
  await expectNoSeriousA11yViolations(page, 'empty state');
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

  test('axe: the setup bar, the routine with its detail open, and the replace list', async ({ page }) => {
    await page.goto('./#seed=1');
    await expectReady(page);
    await expectSetupBar(page);
    await expectNoSeriousA11yViolations(page, 'setup bar');

    await page.goto(`./${ROUTINE_HASH}`);
    await expectReady(page);
    await page.locator('.step[data-step="3"]').click();
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '3');
    await expect(page.locator('.detail .explain')).toBeVisible();
    await expect(page.locator('.detail .replace')).toHaveAttribute('data-state', 'offered');
    // Open every query trace so its statement and parameters are checked too.
    for (const summary of await page.locator('.detail details.trace > summary').all()) await summary.click();
    await expect(page.locator('.detail details.trace:not([open])')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page, 'routine with detail and queries open');

    await page.locator('.detail .replace-toggle').click();
    await expect(page.locator('#replace-list .alternative')).toHaveCount(1);
    await expectNoSeriousA11yViolations(page, 'replace list');

    await page.locator('#replace-list .use-move').click();
    await expect(page.locator('.replace-status')).toContainText('passed the independent validator');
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

    // Song: the radio group takes one Tab stop; Space checks the focused song.
    const song = page.getByRole('radio', { name: /Bachata\s+by Elijah_K/ });
    await tabTo(page, song, 'song');
    await page.keyboard.press('Space');
    await expect(song).toBeChecked();

    // Length: type-ahead on the focused select, which never opens a popup.
    const length = page.getByLabel('Length');
    await tabTo(page, length, 'length');
    await expect(length).toHaveValue('4');
    await page.keyboard.press('8');
    await expect(length).toHaveValue('8');
    await expect(page.getByLabel('Highest level')).toHaveValue('1');
    await expect(page.getByLabel('Start position')).toHaveValue('S_SYNTH_OPEN');

    // Generate with Enter.
    await tabTo(page, page.getByRole('button', { name: 'Generate' }), 'Generate');
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline .step')).toHaveCount(7);

    // Select step 4 (the inside turn) from the timeline.
    const step = page.locator('.step[data-step="3"]');
    await tabTo(page, step, 'step 4');
    await page.keyboard.press('Enter');
    await expect(step).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '3');

    // Expand the query behind the connection into the step.
    const trace = page.locator('.detail .connection-view[data-direction="in"] details.trace');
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

    // The result is announced, focus moves to it, and the timeline changed.
    const status = page.locator('.replace-status');
    await expect(status).toHaveText(/^Step 4 now uses Synthetic open basic \(synthetic fixture\) instead of Synthetic inside turn/);
    await expect(status).toBeFocused();
    await expectVisibleFocus(page, 'replacement result');
    await expect(step).toHaveAttribute('data-move', 'M901');
  });
});
