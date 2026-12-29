import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import {
  archiveItem,
  completedJobs,
  compose,
  count,
  createArchive,
  createDuplicateArchive,
  fileItem,
  logs,
  psql,
  refreshFiles,
  uploadImage,
  waitForCompletedOnPage,
  waitForJobs,
  waitHealthy,
} from './helpers.js'

// 書籍の記述とサンプルの動きが食い違う箇所は test.fail で置く（直して一致すると「予期せず成功」で失敗するので、その時点で外す）。
// 今は食い違いなし

test.describe.serial('第8章: サムネイル生成（パターン1）', () => {
  const name = `thumb-${Date.now()}.png`
  let fileId: string
  const skippedLine = () => `Thumbnail already exists for file: ${fileId}`

  test('8.1.3: アップロードするとサムネイル生成ジョブが実行され、Bull Board に出る', async ({ page }) => {
    await page.goto('/')
    fileId = await uploadImage(page, name)

    await expect(async () => {
      await refreshFiles(page)
      await expect(fileItem(page, name).locator('.thumbnail-badge')).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 60_000 })

    const job = (await completedJobs(page.request)).find((j) => j.data.fileId === fileId)
    expect(job?.name).toBe('generate-thumbnail')
    expect(job?.returnValue?.status).toBe('created')

    await page.goto('/admin/queues/queue/jobs?status=completed')
    await expect(page.getByText('generate-thumbnail').first()).toBeVisible()
  })

  test('8.1.3: 再読み込みすると、ファイル名の横に「サムネイル済」の印が付く', async ({ page }) => {
    await page.goto('/')
    await expect(fileItem(page, name).locator('.thumbnail-badge')).toHaveText('サムネイル済')
  })

  test('8.3.6: 「サムネイル2回生成」でジョブが追加で実行されても、サムネイルは1つ', async ({ page }) => {
    await page.goto('/')
    await fileItem(page, name).getByRole('button', { name: 'サムネイル2回生成' }).click()
    const result = page.locator('#archiveResult')
    await expect(result).toContainText('サムネイル生成ジョブを2件投入しました')
    const jobIds = (await result.innerText()).match(/JobIDs: (\d+), (\d+)/)!.slice(1)

    const jobs = await waitForJobs(page.request, jobIds)
    expect(jobs.map((job) => job.returnValue?.status)).toEqual(['already_exists', 'already_exists'])
    expect(psql(`SELECT count(*) FROM "Thumbnail" WHERE "fileId" = '${fileId}'`)).toBe('1')
    await expect(async () => {
      expect(count(logs('worker'), `${skippedLine()} (skipped by check without lock)`)).toBe(2)
    }).toPass({ timeout: 15_000 })
  })

  test('8.3.6: 「サムネイルを消して2件同時生成」で、片方は caught by unique constraint になり、サムネイルは1つに戻る', async ({ page }) => {
    await page.goto('/')
    await fileItem(page, name).getByRole('button', { name: /サムネイルを消して2件同時生成/ }).click()
    const result = page.locator('#archiveResult')
    await expect(result).toContainText('生成ジョブを2件同時に投入しました')
    const jobIds = (await result.innerText()).match(/JobIDs: (\d+), (\d+)/)!.slice(1)

    const jobs = await waitForJobs(page.request, jobIds)
    expect(jobs.map((job) => job.returnValue?.status)).toContain('already_exists')
    expect(psql(`SELECT count(*) FROM "Thumbnail" WHERE "fileId" = '${fileId}'`)).toBe('1')
    expect(psql(`SELECT count(*) FROM "UploadedFile" WHERE id = '${fileId}'`)).toBe('1')
    await expect(async () => {
      expect(logs('worker')).toContain(`${skippedLine()} (caught by unique constraint)`)
    }).toPass({ timeout: 15_000 })
  })
})

test.describe.serial('第8章: ZIP アーカイブ（パターン2）', () => {
  const names = [1, 2].map((n) => `zip-${Date.now()}-${n}.png`)
  let archive: { id: string; s3Key: string }
  let duplicated: { id: string; s3Key: string; jobIds: string[] }

  async function uploadAll(page: Page) {
    await page.goto('/')
    for (const name of names) {
      await uploadImage(page, name)
    }
  }

  test('8.4.4: 複数のファイルを選んで ZIP を作成すると、一覧に完了が出る', async ({ page }) => {
    await uploadAll(page)
    archive = await createArchive(page, names)
    await waitForCompletedOnPage(page, archive.s3Key)

    const detail = await (await page.request.get(`/api/archives/${archive.id}`)).json()
    const zip = await page.request.get(detail.archive.downloadUrl)
    expect(zip.ok()).toBe(true)
    expect((await zip.body()).subarray(0, 2).toString()).toBe('PK')

    // アーカイブの ID は Bull Board のジョブのデータで確認できる（8.4.9 の手順）
    const job = (await completedJobs(page.request)).find((j) => j.data.archiveId === archive.id)
    expect(job?.returnValue?.status).toBe('completed')
  })

  test('8.1.3 / 8.4.4: 一覧の「ダウンロード」から ZIP を取得できる', async ({ page }) => {
    await page.goto('/')
    const started = page.waitForEvent('download')
    await archiveItem(page, archive.s3Key).getByRole('link', { name: 'ダウンロード' }).click()
    const download = await started
    expect((await readFile(await download.path())).subarray(0, 2).toString()).toBe('PK')
  })

  test('8.4.4: 「2件同時投入」で、片方は処理され、もう片方は skipped になる', async ({ page }) => {
    await page.goto('/')
    duplicated = await createDuplicateArchive(page, names)

    const jobs = await waitForJobs(page.request, duplicated.jobIds)
    expect(jobs.map((job) => job.returnValue?.status).sort()).toEqual(['completed', 'skipped'])
    await waitForCompletedOnPage(page, duplicated.s3Key)
    expect(count(logs('worker'), `Creating archive: ${duplicated.s3Key}`)).toBe(1)
  })

  test('8.4.4: Bull Board で、状態はどちらも completed で、戻り値の片方が skipped', async ({ request }) => {
    const completed = (await completedJobs(request)).filter((job) => duplicated.jobIds.includes(job.id))
    expect(completed).toHaveLength(2)
    expect(completed.map((job) => job.returnValue?.status).sort()).toEqual(['completed', 'skipped'])
  })

  test('8.4.4: ワーカーを2台にしても、同じアーカイブの ZIP は1回だけ作られる', async ({ page, request }) => {
    compose('up', '-d', '--scale', 'app=3', '--scale', 'worker=2')
    await waitHealthy(request)
    expect(compose('ps', '-q', 'worker').trim().split('\n')).toHaveLength(2)

    // どちらのワーカーがどのジョブを取るかは決まらないので、何度か繰り返す
    await page.goto('/')
    for (let round = 0; round < 5; round++) {
      const target = await createDuplicateArchive(page, names)
      const jobs = await waitForJobs(page.request, target.jobIds)
      expect(jobs.map((job) => job.returnValue?.status).sort()).toEqual(['completed', 'skipped'])
      await waitForCompletedOnPage(page, target.s3Key)
      await expect(async () => {
        const workerLogs = logs('worker')
        expect(count(workerLogs, `Creating archive: ${target.s3Key}`)).toBe(1)
        expect(workerLogs).toContain(`Archive ${target.id} already processed or processing, skipping`)
      }).toPass({ timeout: 15_000 })
    }
  })
})
