import tar from 'tar-stream';

/**
 * Tar helper: Create a tarball buffer from a record of files
 */
export async function createTar(files: Record<string, string | Uint8Array>): Promise<Buffer> {
  const pack = tar.pack();

  const tarBufferPromise = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pack.on('data', (chunk) => chunks.push(chunk as Buffer));
    pack.on('error', reject);
    pack.on('end', () => resolve(Buffer.concat(chunks)));
  });

  for (const [name, content] of Object.entries(files)) {
    const buffer = Buffer.from(content as Uint8Array);
    await new Promise<void>((resolve, reject) => {
      pack.entry({ name, mode: 0o755, size: buffer.length }, buffer, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
  pack.finalize();

  return tarBufferPromise;
}

/**
 * Tar helper: Extract files from a tar stream
 */
export async function extractTar(stream: any): Promise<Record<string, Buffer>> {
  const extract = tar.extract();
  const files: Record<string, Buffer> = {};
  const MAX_FILE_SIZE = 1 * 1024 * 1024; // 各ファイル最大 1MB までキャプチャ

  return new Promise((resolve, reject) => {
    extract.on('entry', (header, stream, next) => {
      const chunks: Buffer[] = [];
      let currentSize = 0;
      // 取り出したディレクトリの直下だけを見る。プログラムが下の階層に作った同じ名前のファイルを混ぜない
      const [, fileName, ...rest] = header.name.split('/');

      stream.on('data', (data) => {
        const chunk = data as Buffer;
        if (currentSize < MAX_FILE_SIZE) {
          const remaining = MAX_FILE_SIZE - currentSize;
          const toAdd = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
          chunks.push(toAdd);
          currentSize += toAdd.length;
        }
      });
      stream.on('end', () => {
        if (header.type === 'file' && fileName && rest.length === 0) {
          files[fileName] = Buffer.concat(chunks);
        }
        next();
      });
      stream.on('error', reject);
    });
    extract.on('finish', () => resolve(files));
    extract.on('error', reject);
    stream.pipe(extract);
  });
}
