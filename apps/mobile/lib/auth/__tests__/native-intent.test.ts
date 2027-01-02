import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOAuthRedirectPath, rewriteNativeIntentPath } from '../native-intent';

test('matches the app-scheme callback URL Android delivers', () => {
  // Exact shape from the "Unmatched Route" screen: two slashes, query string.
  assert.ok(isOAuthRedirectPath('vpt://oauthredirect?state=G7Bak4wVtX&code=4/0AX&scope=email'));
});

test('matches the reversed-client-id callback URL', () => {
  assert.ok(
    isOAuthRedirectPath(
      'com.googleusercontent.apps.726639020944-vlr828lmef7mlkuq2n2qip60hd2t2ei9:/oauthredirect?state=x&code=y',
    ),
  );
});

test('matches already-stripped path forms', () => {
  assert.ok(isOAuthRedirectPath('/oauthredirect?state=x'));
  assert.ok(isOAuthRedirectPath('oauthredirect'));
  assert.ok(isOAuthRedirectPath('/oauthredirect'));
});

test('ignores real routes and near-misses', () => {
  assert.ok(!isOAuthRedirectPath('/'));
  assert.ok(!isOAuthRedirectPath('/trip/123'));
  assert.ok(!isOAuthRedirectPath('vpt://trip/123'));
  assert.ok(!isOAuthRedirectPath('/settings'));
  assert.ok(!isOAuthRedirectPath('/oauthredirect2'));
  assert.ok(!isOAuthRedirectPath('/nested/oauthredirect'));
  assert.ok(!isOAuthRedirectPath(''));
});

test('rewrites the OAuth callback to the root route and passes real routes through', () => {
  assert.equal(rewriteNativeIntentPath('vpt://oauthredirect?state=x&code=y'), '/');
  assert.equal(rewriteNativeIntentPath('/oauthredirect?state=x'), '/');
  assert.equal(rewriteNativeIntentPath('/trip/123'), '/trip/123');
  assert.equal(rewriteNativeIntentPath('/'), '/');
});

test('never throws — falls back to passthrough on unexpected input', () => {
  // A throw inside redirectSystemPath can crash the app during deep-link
  // handling; a runtime non-string must degrade to passthrough, not propagate.
  const bogus = undefined as unknown as string;
  assert.equal(rewriteNativeIntentPath(bogus), bogus);
});

test('app/+native-intent.tsx routes the callback through this helper', () => {
  // The route file itself sits outside the lib coverage gate; pin its
  // load-bearing pieces so a refactor that drops the rewrite fails here.
  const nativeIntent = readFileSync(
    new URL('../../../app/+native-intent.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(nativeIntent.includes('rewriteNativeIntentPath'));
  assert.ok(nativeIntent.includes('redirectSystemPath'));
});

test('keeps a Pinpoints route aside and opens its preview', () => {
  const seen: string[] = [];
  const note = (path: string) => seen.push(path) > 0 && path.includes('pinpoints');
  assert.equal(rewriteNativeIntentPath('vpt://trip/new?from=pinpoints&dest=LIS', note), '/trip/new?pinpoints=1');
  assert.equal(rewriteNativeIntentPath('/trip/123', note), '/trip/123');
  assert.equal(rewriteNativeIntentPath('vpt://oauthredirect?code=x', note), '/');
  assert.equal(rewriteNativeIntentPath('/trip/9', () => { throw new Error('no'); }), '/trip/9');
  assert.equal(seen.length, 3);
});
