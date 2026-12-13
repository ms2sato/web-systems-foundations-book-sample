import { expect, test } from '@playwright/test'
import { compose, waitHealthy } from './helpers.js'

// データを消すので、最後に実行する
test('3.3.3: docker compose down -v で、保存したデータも削除される', async ({ page, request }) => {
  test.setTimeout(300_000)
  compose('down', '-v')
  compose('up', '-d')
  await waitHealthy(request)

  await page.goto('/')
  await expect(page.locator('#fileList')).toContainText('ファイルがありません')
  await expect(page.locator('#archiveList')).toContainText('アーカイブがありません')
})
