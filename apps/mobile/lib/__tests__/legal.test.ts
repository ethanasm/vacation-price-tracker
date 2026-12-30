import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DELETE_CONFIRMATION, isDeleteConfirmed, legalLinks } from '../legal';

describe('isDeleteConfirmed', () => {
  it('arms only on the exact confirmation word', () => {
    assert.equal(isDeleteConfirmed(DELETE_CONFIRMATION), true);
    assert.equal(isDeleteConfirmed('  DELETE  '), true);
  });

  it('stays disarmed for anything else', () => {
    for (const typed of ['', 'delete', 'DELET', 'DELETE!', 'DELETE account']) {
      assert.equal(isDeleteConfirmed(typed), false, typed);
    }
  });
});

describe('legalLinks', () => {
  it('builds the public pages on the web origin', () => {
    assert.deepEqual(
      legalLinks('https://app.test').map(({ page, url }) => [page, url]),
      [
        ['support', 'https://app.test/support'],
        ['privacy', 'https://app.test/privacy'],
        ['terms', 'https://app.test/terms'],
        ['account-deletion', 'https://app.test/account-deletion'],
      ],
    );
  });

  it('tolerates a trailing slash on the origin', () => {
    assert.equal(legalLinks('https://app.test//')[0].url, 'https://app.test/support');
  });

  it('labels every link', () => {
    assert.ok(legalLinks('https://app.test').every((link) => link.label.length > 0));
  });
});
