import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retiredModelHint } from '../src/llm.js';

test('retiredModelHint explains retired models and ignores other errors', () => {
  const hint = retiredModelHint('The model `gpt-5-mini` has been deprecated, learn more here', 'LLM_MODEL', 'gpt-6.1-terra');
  assert.match(hint ?? '', /Set LLM_MODEL/);
  assert.match(hint ?? '', /gpt-6\.1-terra/);
  assert.equal(retiredModelHint('Incorrect API key provided', 'LLM_MODEL'), null);
});
