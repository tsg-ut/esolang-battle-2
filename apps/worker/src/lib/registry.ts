// Docker のイメージ名から、レジストリにある今の版 (ダイジェスト) を調べる

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const TIMEOUT_MS = 15 * 1000;

export type ImageReference = {
  registry: string;
  repository: string;
  tag: string;
  // ダイジェストを除いた名前。元の書き方のまま残す
  name: string;
  digest?: string;
};

export function parseImageReference(reference: string): ImageReference {
  const [name, digest] = reference.split('@');
  const parts = name.split('/');
  // 先頭に「.」か「:」があるときだけ、レジストリのホスト名とみなす (Docker と同じ規則)
  const hasRegistry = parts.length > 1 && (/[.:]/.test(parts[0]) || parts[0] === 'localhost');
  const registry = hasRegistry ? parts[0] : 'registry-1.docker.io';
  const path = hasRegistry ? parts.slice(1).join('/') : name;
  const [repository, tag = 'latest'] = path.split(':');
  return {
    registry,
    repository: hasRegistry || repository.includes('/') ? repository : `library/${repository}`,
    tag,
    name,
    digest,
  };
}

/** 401 の応答が示す場所から、匿名で読み取るためのトークンを取る */
async function getToken(challenge: string): Promise<string> {
  const params = Object.fromEntries(
    [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value])
  );
  if (!params.realm) throw new Error('The registry does not support anonymous access');
  const url = new URL(params.realm);
  if (params.service) url.searchParams.set('service', params.service);
  if (params.scope) url.searchParams.set('scope', params.scope);
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Failed to get a registry token: ${response.status}`);
  const body = (await response.json()) as { token?: string; access_token?: string };
  return body.token ?? body.access_token ?? '';
}

async function requestRegistry(
  { registry, repository }: ImageReference,
  path: string,
  method: 'GET' | 'HEAD'
) {
  const url = `https://${registry}/v2/${repository}/${path}`;
  const request = (headers: Record<string, string> = {}) =>
    fetch(url, {
      method,
      headers: { accept: MANIFEST_TYPES, ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  let response = await request();
  if (response.status === 401) {
    const token = await getToken(response.headers.get('www-authenticate') ?? '');
    response = await request({ authorization: `Bearer ${token}` });
  }
  return response;
}

/** 選べるタグ */
export async function listTags(reference: ImageReference): Promise<string[]> {
  const response = await requestRegistry(reference, 'tags/list', 'GET');
  if (!response.ok) throw new Error(`Failed to list the tags (${response.status})`);
  return ((await response.json()) as { tags: string[] | null }).tags ?? [];
}

/** タグが今指しているダイジェスト。タグの代わりにダイジェストを渡すと、存在することを確かめる */
export async function resolveDigest(reference: ImageReference) {
  const { repository, tag } = reference;
  const response = await requestRegistry(reference, `manifests/${tag}`, 'HEAD');
  if (!response.ok) throw new Error(`${repository}:${tag} was not found (${response.status})`);
  const digest = response.headers.get('docker-content-digest');
  if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`The registry returned no digest for ${repository}:${tag}`);
  }
  return digest;
}
