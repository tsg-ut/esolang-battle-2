import { describe, expect, it } from 'vitest';

import { parseImageReference } from './registry';

const digest = `sha256:${'a'.repeat(64)}`;

describe('parseImageReference', () => {
  it.each([
    ['esolang/python3', 'registry-1.docker.io', 'esolang/python3', 'latest', undefined],
    ['esolang/cpp-gcc:2.6.0', 'registry-1.docker.io', 'esolang/cpp-gcc', '2.6.0', undefined],
    ['ubuntu', 'registry-1.docker.io', 'library/ubuntu', 'latest', undefined],
    ['ghcr.io/org/team/lang:1', 'ghcr.io', 'org/team/lang', '1', undefined],
    ['localhost:5000/lang', 'localhost:5000', 'lang', 'latest', undefined],
    [`esolang/cpp-gcc:2.6.0@${digest}`, 'registry-1.docker.io', 'esolang/cpp-gcc', '2.6.0', digest],
  ])('%s', (reference, registry, repository, tag, expectedDigest) => {
    expect(parseImageReference(reference)).toEqual({
      registry,
      repository,
      tag,
      name: reference.split('@')[0],
      digest: expectedDigest,
    });
  });
});
