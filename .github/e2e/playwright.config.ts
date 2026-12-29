import { defineConfig } from '@playwright/test'

// 書籍の読者の操作を、起動済みの `docker compose` 環境に対して再現する。
// テストは台数を変えたりデータを消したりするので、使い捨ての環境（CI）向け
export default defineConfig({
  testDir: './tests',
  // 1つの環境を全テストで共有するので、ファイル名の順に1つずつ実行する
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL: 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
