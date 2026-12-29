import { expect, test } from '@playwright/test'
import { compose, fileItem, uploadImage, waitHealthy } from './helpers.js'

test.describe.serial('第3章: サンプル環境とスケールアウト', () => {
  test('3.3.1 / 8.1.3: トップページに3つのブロックとボタンが並ぶ', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([/画像をアップロード/, /アップロード済みファイル/, /アーカイブ一覧/])
    await expect(page.getByRole('button', { name: 'ZIPアーカイブを作成' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '2件同時投入（デバッグ用）' })).toBeDisabled()
  })

  test('0.5 / 3.3.2: --scale app=3 で、再読み込みすると応答するサーバーが変わる', async ({ page, request }) => {
    compose('up', '-d', '--scale', 'app=3')
    await waitHealthy(request)

    // 毎回変わるとは限らないので、何度か読み込んで3台が現れることを確かめる
    const onPage = new Set<string>()
    await expect(async () => {
      await page.goto('/')
      onPage.add(await page.locator('.hostname').innerText())
      expect(onPage.size).toBe(3)
    }).toPass({ timeout: 90_000, intervals: [500] })

    const onHealth = new Set<string>()
    await expect(async () => {
      onHealth.add((await (await request.get('/health')).json()).hostname)
      expect(onHealth.size).toBe(3)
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
      expect(seen.size).toBe(3)
    }).toPass({ timeout: 90_000, intervals: [500] })
  })
})
