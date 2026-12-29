import { expect, test, type Locator, type Page } from '@playwright/test'
import { uploadFile } from './helpers.js'

const TITLE = 'ERROR（直近5分）'
const tile = (page: Page) => page.getByTestId(`data-testid Panel header ${TITLE}`)

// タイルに表示されている件数
async function errorCount(panel: Locator): Promise<number> {
  const text = (await panel.innerText()).replace(TITLE, '')
  return Number(text.match(/\d+/)?.[0] ?? NaN)
}

// タイルのどこかが赤く塗られているか（背景色かグラデーションを調べる）
function isRed(panel: Locator): Promise<boolean> {
  return panel.evaluate((root) =>
    [root, ...root.querySelectorAll('*')].some((element) => {
      const style = getComputedStyle(element)
      const colors = `${style.backgroundColor} ${style.backgroundImage}`.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)
      return [...colors].some(([, r, g, b]) => +r > 150 && +r - +g > 60 && +r - +b > 60)
    }),
  )
}

test('9.4.2: ERROR ログが出ると、エラーウォッチのタイルが赤くなる', async ({ page }) => {
  test.setTimeout(300_000)
  const dashboard = 'http://localhost:3001/d/error-watch'

  // ここまでの操作では ERROR が出ていない
  await page.goto(dashboard)
  await expect(async () => {
    expect(await errorCount(tile(page))).toBe(0)
  }).toPass({ timeout: 60_000 })
  expect(await isRed(tile(page))).toBe(false)

  // 中身が画像ではないファイルをアップロードすると、サムネイル生成が失敗して ERROR になる
  await page.goto('/')
  await uploadFile(page, `broken-${Date.now()}.png`, Buffer.from('this is not an image'))

  await expect(async () => {
    await page.goto(dashboard)
    await expect(tile(page)).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(2_000)
    expect(await errorCount(tile(page))).toBeGreaterThanOrEqual(1)
    expect(await isRed(tile(page))).toBe(true)
  }).toPass({ timeout: 180_000, intervals: [5_000] })
  await expect(page.getByText('Non-retryable error').first()).toBeVisible()
})
