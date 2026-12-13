import { expect, test } from '@playwright/test'
import { completedJobs, createArchive, logs, psql, uploadImage, waitForCompletedOnPage } from './helpers.js'

test.describe.serial('第8章: 回収ジョブ', () => {
  let archiveId: string

  test('8.4.9: PROCESSING のまま止まったレコードが回収され、COMPLETED に戻る', async ({ page }) => {
    test.setTimeout(300_000)
    await page.goto('/')
    const name = `sweep-${Date.now()}.png`
    await uploadImage(page, name)
    const archive = await createArchive(page, [name])
    archiveId = archive.id
    await waitForCompletedOnPage(page, archive.s3Key)

    psql(`UPDATE "Archive"
          SET status = 'PROCESSING', "startedAt" = now() - interval '10 minutes', "completedAt" = NULL
          WHERE id = '${archiveId}'`)

    // 回収ジョブは毎分実行される
    await expect(async () => {
      expect(logs('worker')).toContain(`Recovered stuck archive: ${archiveId}`)
    }).toPass({ timeout: 150_000, intervals: [5_000] })
    await waitForCompletedOnPage(page, archive.s3Key)

    // Bull Board には、回収ジョブの結果と、新しく積まれた create-archive の両方が出る
    await expect(async () => {
      const jobs = await completedJobs(page.request)
      expect(jobs.filter((j) => j.name === 'create-archive' && j.data.archiveId === archiveId)).toHaveLength(2)
      expect(jobs.some((j) => j.name === 'sweep-stuck-archives' && j.returnValue?.recovered === 1)).toBe(true)
    }).toPass({ timeout: 30_000 })
  })

  test('8.4.9 書籍: ログに「Processing create-archive job <ID>: create-archive」が出る ／ 今: その形の行はない', async () => {
    test.fail()
    expect(logs('worker')).toMatch(/Processing create-archive job \d+: create-archive/)
  })
})
