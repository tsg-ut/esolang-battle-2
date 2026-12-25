/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  transpilePackages: ['@esolang-battle/db', '@esolang-battle/common'],
  // next/image は使っていないため、誰でも呼べる画像変換 (/_next/image) を無効にする
  images: { unoptimized: true },
};

module.exports = nextConfig;
