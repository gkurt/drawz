import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { channelsOf, formatColor, parseColor } from './color.ts';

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
