// Browser smoke test on the built site with mobile emulation (plan §5.1, §14;
// task 20; R9.1): generate, play, explain, graph view, and replace.
//
// Determinism: the synthetic fixture graph is committed, the seed is fixed in
// the URL hash and the planner is seeded, so the same routine comes back on
// every run (asserted below move by move). Playback waits on the audio clock
// and the page's own readout, never on fixed sleeps.
import { expect, test } from '@playwright/test';
import { audioTime, expectReady, expectSetupBar, FIXTURE, useFixtureGraph } from './support';

const SONG = { id: 'eleven-bachata', title: 'ElevenBachata' };
const SEED = 1;
/** Seed 1, intermediate, from the synthetic open hold, 8 blocks of "ElevenBachata". */
const ROUTINE = ['M906', 'M901', 'M902', 'M903', 'M904', 'M906', 'M905'];
/** Block start times of "ElevenBachata" (public/data/songs/eleven-bachata.json). */
const BLOCK_START_S = [0, 3.636, 7.273, 10.909, 14.545, 18.182, 21.818, 25.455];
const WINDOW_END_S = 29.091;

test.describe('with the synthetic fixture graph', () => {
  test.beforeEach(async ({ page }) => {
    await useFixtureGraph(page);
  });

  test('generate, play, seek, explain and replace', async ({ page }) => {
    await page.goto(`./#seed=${SEED}`);
    await expectReady(page);

    // The intercepted graph is the synthetic fixture, and the footer reflects its counts.
    const footer = page.locator('footer.foot');
    await expect(footer).toContainText(
      `Powered by Relate 1.4.0 · ${FIXTURE.counts.moves} moves · ${FIXTURE.counts.states} positions · ${FIXTURE.counts.can_follow} verified transitions`,
    );
    expect(FIXTURE.load.label).toMatch(/^SYNTHETIC FIXTURE, not reviewed by an instructor/);

    // ElevenBachata is the single active track, already selected.
    await expect(page.locator('.song-single')).toContainText(SONG.title);
    await expectSetupBar(page);
    await page.getByLabel('Level').selectOption({ label: 'Intermediate' });
    const start = page.getByLabel('Start hold');
    await start.selectOption('S_SYNTH_OPEN');
    await expect(start.locator('option:checked')).toHaveText('Synthetic open hold (synthetic fixture)');
    await page.getByLabel('Length').selectOption('8');
    await page.locator('.seed-drawer > summary').click();
    await expect(page.getByLabel('Seed')).toHaveValue(String(SEED));
    await page.getByRole('button', { name: 'Build routine' }).click();

    // The routine appears on the timeline, every move labelled synthetic.
    await expect(page.getByRole('heading', { name: `${ROUTINE.length}-move routine · 8 bars` })).toBeVisible();
    const steps = page.locator('.timeline .step');
    await expect(steps).toHaveCount(ROUTINE.length);
    expect(await steps.evaluateAll((els) => els.map((e) => e.getAttribute('data-move')))).toEqual(ROUTINE);
    for (const title of await page.locator('.timeline .step-title').allTextContents()) {
      expect(title).toMatch(/\(synthetic fixture\)$/);
    }
    await expect(page.locator('.timeline .block')).toHaveCount(8);
    await expect(page.locator('.timeline .section')).toHaveCount(2);
    // The 16-count move spans blocks 7 and 8 (step index 6).
    await expect(page.locator('.step[data-step="6"]')).toHaveAttribute('data-blocks', '2');
    await expect(page.locator('.step[data-step="6"] .step-meta')).toHaveText('16 counts, blocks 7 and 8');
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

    // Seek by clicking later blocks: both blocks of the 16-count move (blocks 7 and 8) select step 7.
    for (const block of [7, 6]) {
      await page.getByRole('button', { name: `Block ${block + 1}: seek to its count 1` }).click();
      await expect(readout).toHaveAttribute('data-block', String(block));
      await expect(readout).toHaveAttribute('data-count', '1');
      await expect(page.locator('.step[data-step="6"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.detail')).toHaveAttribute('data-step', '6');
      await expect(page.locator('#detail-heading')).toHaveText('Step 7 of 7: Synthetic 16-count shine (synthetic fixture)');
      await expect.poll(() => audioTime(page)).toBeCloseTo(BLOCK_START_S[block]!, 1);
    }
    await page.getByRole('button', { name: 'Block 6: seek to its count 1' }).click();
    await expect(page.locator('.detail')).toHaveAttribute('data-step', '5');
    await expect(page.locator('#detail-heading')).toHaveText('Step 6 of 7: Synthetic inside turn (synthetic fixture)');

    // Explain: plain-English connection cue plus the collapsed Relate query and provenance behind it.
    const into = page.locator('.detail .bridge-item[data-direction="in"]');
    await expect(into).toHaveAttribute('data-kind', 'pair');
    await expect(into.locator('.bridge-label')).toContainText('Synthetic open-out (synthetic fixture)');
    await expect(into.locator('.bridge-cue')).toHaveText('Synthetic cue from M904 to M906 (fixture, not reviewed).');
    const trace = into.locator('details.trace');
    await expect(trace.locator('.trace-statement')).toBeHidden();
    await trace.getByText('Show the Relate query', { exact: false }).click();
    await expect(trace).toHaveAttribute('open', '');
    await expect(trace.locator('.pair-id')).toHaveText('transition-M904-M906');
    await expect(trace.locator('.pair-reviewer')).toHaveText('Placeholder Reviewer (synthetic fixture)');
    const queryId = await trace.getAttribute('data-query');
    expect(queryId).toBeTruthy();
    await expect(trace.locator('.trace-id')).toHaveText(queryId!);
    await expect(trace.locator('.trace-statement')).toBeVisible();
    await expect(trace.locator('.trace-statement')).toContainText('MATCH (a:Move {id: $from})');
    await expect(trace.locator('.trace-statement')).toContainText('CAN_FOLLOW');
    const params = JSON.parse((await trace.locator('.trace-params').textContent()) ?? 'null') as Record<string, unknown>;
    expect(params).toMatchObject({ from: 'M904', to: 'M906' });

    // Replace: open the alternatives, use one, and the timeline and announcement follow.
    const replace = page.locator('.detail .replace');
    await expect(replace).toHaveAttribute('data-state', 'offered');
    const toggle = replace.locator('.replace-toggle');
    await expect(toggle).toHaveText('Show 1 compatible move');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const alternative = page.locator('#replace-list .alternative').first();
    await expect(alternative).toBeVisible();
    // On the phone viewport, long cue labels wrap instead of pushing the page sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The only move with reviewed pairs from M904 and into M905 at this level.
    const replacement = 'M901';
    const replacementTitle = 'Synthetic open basic (synthetic fixture)';
    await expect(alternative).toHaveAttribute('data-move', replacement);
    await expect(alternative.locator('h4')).toHaveText(replacementTitle);
    await alternative.getByRole('button', { name: `Use this move: ${replacementTitle}, for step 6` }).click();
    const statusBar = page.locator('.replace-status-bar');
    await expect(statusBar).toHaveAttribute('role', 'status');
    await expect(page.locator('.replace-status')).toHaveText(
      `Step 6 swapped from Synthetic inside turn (synthetic fixture) to ${replacementTitle} — both neighboring connections verified.`,
    );
    await expect(page.locator('.step[data-step="5"]')).toHaveAttribute('data-move', replacement);
    expect(await steps.evaluateAll((els) => els.map((e) => e.getAttribute('data-move')))).toEqual(
      ROUTINE.map((m, i) => (i === 5 ? replacement : m)),
    );
    await expect(page.locator('.routine-meta.edited')).toContainText(`step 6 → ${replacementTitle}`);
    await expect(page.locator('.detail')).toHaveAttribute('data-move', replacement);

    // Relate Graph tab highlights the swapped step cleanly.
    await page.getByRole('tab', { name: 'Relate Graph' }).click();
    await expect(page.locator('.graph-view')).toBeVisible();
    await expect(page.locator('.chain-node.replaced')).toBeVisible();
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
    await expect(toggle).toHaveText('No compatible swaps');
    await expect(toggle).toHaveAttribute('aria-describedby', 'replace-reason');
    const reason = replace.locator('#replace-reason');
    await expect(reason).toHaveAttribute('data-code', 'no-replacement');
    await expect(reason).toContainText('No replacement for step 2');
    await expect(page.locator('#replace-list')).toHaveCount(0);
  });
});

test('the production reviewed graph builds a routine on ElevenBachata and shows Relate Graph', async ({ page }) => {
  await page.goto('./#song=eleven-bachata&level=0&start=S_OPEN_TWO&blocks=4&seed=1429128013');
  await expectReady(page);
  await expect(page.locator('footer.foot')).toContainText(
    'Powered by Relate 1.4.0 · 15 moves · 3 positions · 58 verified transitions',
  );
  await expect(page.locator('.fixture-banner')).toHaveCount(0);
  await expect(page.getByText('synthetic fixture', { exact: false })).toHaveCount(0);
  await expect(page.locator('.timeline .step')).toHaveCount(4);
  await expect(page.locator('.detail .cue-card')).toBeVisible();
  await expect(page.locator('.detail .bridge-card')).toBeVisible();

  await page.getByRole('tab', { name: 'Relate Graph' }).click();
  await expect(page.locator('.graph-view')).toBeVisible();
  await expect(page.locator('.rejected-reasons')).toContainText('Blocked by Relate');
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
  await expect(page.locator('footer.foot')).toContainText(/Powered by Relate 1\.4\.0/);
});
