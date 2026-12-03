import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { channelsOf, CLEAR_COLOR, colorSwatches, formatColor, parseColor, shownColor, storedPick } from './color.ts';

describe('formatColor', () => {
  it('writes each model the way the tools that read it do', () => {
    assert.equal(formatColor('hex', '#2e7dee'), '#2e7dee');
    assert.equal(formatColor('rgb', '#2e7dee'), 'rgb(46 125 238)');
    assert.equal(formatColor('hsl', '#000000'), 'hsl(0 0% 0%)');
    assert.equal(formatColor('hsb', '#ff0000'), 'hsb(0 100% 100%)');
  });

  it('carries an opacity only where there is one', () => {
    assert.equal(formatColor('hex', '#2e7dee80'), '#2e7dee80');
    assert.equal(formatColor('rgb', '#2e7dee80'), 'rgb(46 125 238 / 50%)');
    assert.equal(formatColor('hsb', '#ff000080'), 'hsb(0 100% 100% / 50%)');
  });
});

describe('parseColor', () => {
  it('reads hex however it arrives', () => {
    assert.equal(parseColor('#2E7DEE'), '#2e7dee');
    assert.equal(parseColor('2e7dee'), '#2e7dee');
    assert.equal(parseColor('  #f80 '), '#ff8800');
    assert.equal(parseColor('#2e7dee80'), '#2e7dee80');
  });

  it('reads the functional models, comma-separated or not', () => {
    assert.equal(parseColor('rgb(46 125 238)'), '#2e7dee');
    assert.equal(parseColor('rgba(46, 125, 238, 0.5)'), '#2e7dee80');
    assert.equal(parseColor('rgb(100% 0% 0%)'), '#ff0000');
    assert.equal(parseColor('hsl(0 0% 0%)'), '#000000');
    assert.equal(parseColor('hsb(0, 100%, 100%)'), '#ff0000');
  });

  it('takes an opacity as a percent or a fraction', () => {
    assert.equal(parseColor('rgb(46 125 238 / 50%)'), '#2e7dee80');
    assert.equal(parseColor('rgb(46 125 238 / .5)'), '#2e7dee80');
  });

  it('round-trips whatever the swatch copied', () => {
    assert.equal(parseColor(formatColor('hex', '#2e7dee')), '#2e7dee');
    assert.equal(parseColor(formatColor('rgb', '#2e7dee')), '#2e7dee');
    // The angular models are written in whole percents, the precision a person pastes into
    // a stylesheet, so a round trip comes back within a step of the channel.
    for (const format of ['hsl', 'hsb'] as const) {
      const back = channelsOf(parseColor(formatColor(format, '#2e7dee'))!);
      const from = channelsOf('#2e7dee');
      for (const ch of ['r', 'g', 'b'] as const) assert.ok(Math.abs(back[ch] - from[ch]) <= 3, `${format} ${ch}`);
    }
  });

  it('refuses what it cannot read rather than guessing', () => {
    assert.equal(parseColor(''), null);
    assert.equal(parseColor('rebeccapurple'), null);
    assert.equal(parseColor('rgb(1 2)'), null);
    assert.equal(parseColor('lab(50% 40 59)'), null);
  });
});

describe('a colour that may be taken away', () => {
  const fill = { none: true } as const;

  it('stores a clear pick as none, and a clear contrasting colour as clear', () => {
    const contrasted = { ...fill, keepsClear: true } as const;
    assert.equal(storedPick(fill, '#c8102e00'), null);
    assert.equal(storedPick(fill, '#c8102e0d'), '#c8102e0d');
    assert.equal(storedPick(contrasted, '#c8102e00'), '#c8102e00');
    assert.equal(storedPick({}, '#c8102e00'), '#c8102e00');
  });

  it('shows none as the clear colour it was picked as, so the next pick starts from that', () => {
    assert.equal(shownColor(fill, '#c8102e', null), '#c8102e');
    assert.equal(shownColor(fill, null, '#2e7dee00'), '#2e7dee00');
    assert.equal(shownColor(fill, null, '#2e7dee'), CLEAR_COLOR, 'a pick that was not clear is not what none stands for');
    assert.equal(shownColor({}, null, '#2e7dee00'), null);
  });

  it('offers the clear swatch first', () => {
    assert.deepEqual(colorSwatches(fill, ['#fff']), [CLEAR_COLOR, '#fff']);
    assert.deepEqual(colorSwatches({}, ['#fff']), ['#fff']);
  });
});
