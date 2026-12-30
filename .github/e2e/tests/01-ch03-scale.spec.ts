import { expect, test } from '@playwright/test'
import { fileItem, uploadImage } from './helpers.js'

test.describe.serial('第3章: サンプル環境とスケールアウト', () => {
  test('3.3.1 / 8.1.3: トップページに3つのブロックとボタンが並ぶ', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([/画像をアップロード/, /アップロード済みファイル/, /アーカイブ一覧/])
    await expect(page.getByRole('button', { name: 'ZIPアーカイブを作成' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '2件同時投入（デバッグ用）' })).toBeDisabled()
  })

  test('0.5 / 3.3.2: 何度も再読み込みすると、応答するサーバーが変わる', async ({ page, request }) => {
    // 毎回変わるとは限らないので、何度も読み込んで2台が現れることを確かめる
    const onPage = new Set<string>()
    await expect(async () => {
      await page.goto('/')
      onPage.add(await page.locator('.hostname').innerText())
      expect(onPage.size).toBe(2)
    }).toPass({ timeout: 90_000, intervals: [500] })

    const onHealth = new Set<string>()
    await expect(async () => {
      onHealth.add((await (await request.get('/health')).json()).hostname)
      expect(onHealth.size).toBe(2)
    }).toPass({ timeout: 60_000, intervals: [500] })
  })

  test('3.3.3: アップロードしたファイルは、別のサーバーが応答しても一覧に残る', async ({ page }) => {
    await page.goto('/')
    const name = `ch3-${Date.now()}.png`
    await uploadImage(page, name)

    const seen = new Set<string>()
    await expect(async () => {
      await page.reload()
      await expect(fileItem(page, name)).toBeVisible()
      seen.add(await page.locator('.hostname').innerText())
      expect(seen.size).toBe(2)
    }).toPass({ timeout: 90_000, intervals: [500] })
  })
})
