// Browser smoke test on the built site with mobile emulation (plan §5.1, §14;
// task 20; R9.1): generate, play, explain and replace.
//
// Determinism: the synthetic fixture graph is committed, the seed is fixed in
// the URL hash and the planner is seeded, so the same routine comes back on
// every run (asserted below move by move). Playback waits on the audio clock
// and the page's own readout, never on fixed sleeps.
import { expect, test } from '@playwright/test';
import { audioTime, expectReady, expectSetupBar, FIXTURE, useFixtureGraph } from './support';

const SONG = { id: 'elijah-k-bachata', label: /Bachata\s+by Elijah_K/ };
const SEED = 1;
/** Seed 1, intermediate, from the synthetic open hold, 8 blocks of "Bachata". */
const ROUTINE = ['M902', 'M904', 'M905', 'M906', 'M901', 'M902', 'M904'];
/** Block start times of "Bachata" (public/data/songs/elijah-k-bachata.json). */
const BLOCK_START_S = [0.551, 4.551, 8.551, 12.55, 16.556, 20.555, 24.555, 28.555];
const WINDOW_END_S = 32.554;

test.describe('with the synthetic fixture graph', () => {
  test.beforeEach(async ({ page }) => {
    await useFixtureGraph(page);
  });

  test('generate, play, seek, explain and replace', async ({ page }) => {
    await page.goto(`./#seed=${SEED}`);
    await expectReady(page);

    // The intercepted graph is the synthetic fixture, and the page says so through its labels.
    const footer = page.locator('footer.foot');
    await expect(footer).toContainText(`Catalog ${FIXTURE.catalog_hash.slice(0, 12)}`);
    await expect(footer).toContainText(`${FIXTURE.counts.moves} moves, ${FIXTURE.counts.states} positions, ${FIXTURE.counts.can_follow} transitions`);
    await expect(footer).toContainText(/Relate 1\.4\.0 runs in a worker, in memory/);
    expect(FIXTURE.load.label).toMatch(/^SYNTHETIC FIXTURE, not reviewed by an instructor/);

    // Choose the song, level, start position and length.
    await page.getByRole('radio', { name: SONG.label }).check();
    await expectSetupBar(page);
    await page.getByLabel('Highest level').selectOption({ label: 'Intermediate' });
    const start = page.getByLabel('Start position');
    await start.selectOption('S_SYNTH_OPEN');
    await expect(start.locator('option:checked')).toHaveText('Synthetic open hold (synthetic fixture)');
    await page.getByLabel('Length').selectOption('8');
    await expect(page.getByLabel('Seed')).toHaveValue(String(SEED));
    await page.getByRole('button', { name: 'Generate' }).click();

    // The routine appears on the timeline, every move labelled synthetic.
    await expect(page.getByRole('heading', { name: `Routine: ${ROUTINE.length} moves, 8 blocks` })).toBeVisible();
    const steps = page.locator('.timeline .step');
    await expect(steps).toHaveCount(ROUTINE.length);
    expect(await steps.evaluateAll((els) => els.map((e) => e.getAttribute('data-move')))).toEqual(ROUTINE);
    for (const title of await page.locator('.timeline .step-title').allTextContents()) {
      expect(title).toMatch(/\(synthetic fixture\)$/);
    }
    await expect(page.locator('.timeline .block')).toHaveCount(8);
    await expect(page.locator('.timeline .section')).toHaveCount(2);
    // The 16-count move spans blocks 3 and 4.
    await expect(page.locator('.step[data-step="2"]')).toHaveAttribute('data-blocks', '2');
    await expect(page.locator('.step[data-step="2"] .step-meta')).toHaveText('16 counts, blocks 3 and 4');
    await expect(page).toHaveURL(new RegExp(`#song=${SONG.id}&level=1&start=S_SYNTH_OPEN&blocks=8&seed=${SEED}$`));

    // Play: the audio clock advances inside the routine window and the active block and step follow it.
    const readout = page.locator('.player .readout');
    await expect(readout).toHaveAttribute('data-block', '0');
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '0');
    await page.getByRole('button', { name: 'Play the routine excerpt' }).click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect(readout).toHaveAttribute('data-block', '1', { timeout: 20_000 });
    await expect(page.locator('.block[data-block="1"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.step[data-step="1"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '1');
    const playedTo = await audioTime(page);
    expect(playedTo).toBeGreaterThanOrEqual(BLOCK_START_S[1]! - 0.05);
    expect(playedTo).toBeLessThan(WINDOW_END_S);

    // Pause: the clock stops.
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Play the routine excerpt' })).toBeVisible();
    expect(await page.locator('.player audio').evaluate((el) => (el as HTMLAudioElement).paused)).toBe(true);
    const pausedAt = await audioTime(page);
    await page.waitForTimeout(400);
    expect(await audioTime(page)).toBe(pausedAt);

    // Seek by clicking later blocks: both blocks of the 16-count move select it.
    for (const block of [3, 2]) {
      await page.getByRole('button', { name: `Block ${block + 1}: seek to its count 1` }).click();
      await expect(readout).toHaveAttribute('data-block', String(block));
      await expect(readout).toHaveAttribute('data-count', '1');
      await expect(page.locator('.step[data-step="2"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.detail')).toHaveAttribute('data-step', '2');
      await expect(page.locator('#detail-heading')).toHaveText('Step 3 of 7: Synthetic 16-count shine (synthetic fixture)');
      await expect.poll(() => audioTime(page)).toBeCloseTo(BLOCK_START_S[block]!, 1);
    }
    await page.getByRole('button', { name: 'Block 5: seek to its count 1' }).click();
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '3');
    await expect(page.locator('#detail-heading')).toHaveText('Step 4 of 7: Synthetic inside turn (synthetic fixture)');

    // Explain: the nearby path, the review cue, and the query behind it.
    const into = page.locator('.detail .connection-view[data-direction="in"]');
    await expect(into).toHaveAttribute('data-kind', 'pair');
    await expect(into.locator('.path')).toContainText('Synthetic 16-count shine (synthetic fixture)');
    await expect(into.locator('.pair-id')).toHaveText('transition-M905-M906');
    await expect(into.locator('.pair-cue')).toHaveText('Synthetic cue from M905 to M906 (fixture, not reviewed).');
    await expect(into.locator('.pair-reviewer')).toHaveText('Placeholder Reviewer (synthetic fixture)');
    const trace = into.locator('details.trace');
    await expect(trace.locator('.trace-statement')).toBeHidden();
    await trace.getByText('Show the Relate query', { exact: false }).click();
    await expect(trace).toHaveAttribute('open', '');
    const queryId = await trace.getAttribute('data-query');
    expect(queryId).toBeTruthy();
    await expect(trace.locator('.trace-id')).toHaveText(queryId!);
    await expect(trace.locator('.trace-statement')).toBeVisible();
    await expect(trace.locator('.trace-statement')).toContainText('MATCH (a:Move {id: $from})');
    await expect(trace.locator('.trace-statement')).toContainText('CAN_FOLLOW');
    const params = JSON.parse((await trace.locator('.trace-params').textContent()) ?? 'null') as Record<string, unknown>;
    expect(params).toMatchObject({ from: 'M905', to: 'M906' });

    // Replace: open the alternatives, use one, and the timeline and the announcement follow.
    const replace = page.locator('.detail .replace');
    await expect(replace).toHaveAttribute('data-state', 'offered');
    const toggle = replace.locator('.replace-toggle');
    await expect(toggle).toHaveText('Replace this move (1 alternative)');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const alternative = page.locator('#replace-list .alternative').first();
    await expect(alternative).toBeVisible();
    // On the phone viewport, long cue labels wrap instead of pushing the page sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The only move with reviewed pairs from M905 and into M901 at this level.
    const replacement = 'M901';
    const replacementTitle = 'Synthetic open basic (synthetic fixture)';
    await expect(alternative).toHaveAttribute('data-move', replacement);
    await expect(alternative.locator('h4')).toHaveText(replacementTitle);
    await alternative.getByRole('button', { name: `Use this move: ${replacementTitle}, for step 4` }).click();
    const status = page.locator('.replace-status');
    await expect(status).toHaveAttribute('role', 'status');
    await expect(status).toHaveText(
      `Step 4 now uses ${replacementTitle} instead of Synthetic inside turn (synthetic fixture). The changed routine passed the independent validator.`,
    );
    await expect(page.locator('.step[data-step="3"]')).toHaveAttribute('data-move', replacement);
    expect(await steps.evaluateAll((els) => els.map((e) => e.getAttribute('data-move')))).toEqual(
      ROUTINE.map((m, i) => (i === 3 ? replacement : m)),
    );
    await expect(page.locator('.routine-meta.edited')).toContainText(`step 4 now uses ${replacementTitle} (was Synthetic inside turn (synthetic fixture))`);
    await expect(page.locator('.detail')).toHaveAttribute('data-move', replacement);
  });

  test('a step without alternatives disables Replace and says why', async ({ page }) => {
    await page.goto(`./#song=${SONG.id}&level=1&start=S_SYNTH_OPEN&blocks=8&seed=${SEED}`);
    await expectReady(page);
    await expect(page.locator('.timeline .step')).toHaveCount(ROUTINE.length);
    await page.locator('.step[data-step="1"]').click();
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '1');
    const replace = page.locator('.detail .replace');
    await expect(replace).toHaveAttribute('data-state', 'none');
    const toggle = replace.locator('.replace-toggle');
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute('aria-describedby', 'replace-reason');
    const reason = replace.locator('#replace-reason');
    await expect(reason).toContainText('No replacement is available.');
    await expect(reason).toContainText('The routine stays as it is.');
    await expect(page.locator('#replace-list')).toHaveCount(0);
  });
});

test('the production graph shows the empty state and offers no setup choices', async ({ page }) => {
  await page.goto('./');
  await expectReady(page);
  const empty = page.locator('.empty');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('No reviewed routine is available yet: the catalog has 0 approved moves.');
  const counts = empty.locator('.counts dd');
  await expect(counts).toHaveText(['0', '0', '0']);
  await expect(page.locator('.counts dt')).toHaveText(['Moves', 'Positions', 'Transitions']);
  await expect(page.getByRole('form', { name: 'Routine setup' })).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate' })).toHaveCount(0);
  await expect(page.locator('footer.foot')).toContainText('0 moves, 0 positions, 0 transitions');
  await expect(page.locator('.fixture-banner')).toHaveCount(0);
  await expect(page.getByText('synthetic fixture', { exact: false })).toHaveCount(0);
});

test('a failed engine load offers Retry, and Retry loads the graph', async ({ page }) => {
  const wasm = '**/relate/relate_bg.wasm';
  await page.context().route(wasm, (route) => route.abort('failed'));
  await page.goto('./');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The graph engine did not load.', { timeout: 30_000 });
  await expect(page.locator('main.shell')).toHaveAttribute('data-graph-state', 'failed');
  await expect(page.locator('footer.foot')).toHaveCount(0);
  await page.context().unroute(wasm);
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expectReady(page);
  await expect(page.locator('footer.foot')).toContainText(/Relate 1\.4\.0 runs in a worker/);
});
