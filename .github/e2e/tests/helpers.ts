import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, type APIRequestContext, type Page } from '@playwright/test'

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

export function compose(...args: string[]): string {
  return execFileSync('docker', ['compose', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

export const logs = (service: string) => compose('logs', '--no-color', '--no-log-prefix', service)

export const psql = (sql: string) =>
  compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'app', '-v', 'ON_ERROR_STOP=1', '-tAc', sql).trim()

export async function waitHealthy(request: APIRequestContext): Promise<void> {
  await expect(async () => {
    expect((await request.get('/health')).ok()).toBe(true)
  }).toPass({ timeout: 90_000 })
}

export type Job = {
  id: string
  name: string
  data: { fileId?: string; archiveId?: string }
  returnValue: { status?: string; recovered?: number } | null
}

// Bull Board の画面が使っている API から、完了したジョブを取得する
export async function completedJobs(request: APIRequestContext): Promise<Job[]> {
  const res = await request.get('/admin/queues/api/queues?activeQueue=jobs&status=completed&jobsPerPage=200')
  expect(res.ok()).toBe(true)
  return (await res.json()).queues[0].jobs
}

export async function waitForJobs(request: APIRequestContext, ids: string[]): Promise<Job[]> {
  let found: Job[] = []
  await expect(async () => {
    const jobs = await completedJobs(request)
    found = ids.map((id) => jobs.find((job) => job.id === id)).filter((job) => job !== undefined)
    expect(found).toHaveLength(ids.length)
  }).toPass({ timeout: 60_000 })
  return found
}

export const fileItem = (page: Page, name: string) => page.locator('#fileList .file-item', { hasText: name })
export const archiveItem = (page: Page, s3Key: string) =>
  page.locator('#archiveList .archive-item', { hasText: s3Key })

export const refreshFiles = (page: Page) =>
  page.locator('.section', { hasText: 'アップロード済みファイル' }).getByRole('button', { name: '更新' }).click()
export const refreshArchives = (page: Page) =>
  page.locator('.section', { hasText: 'アーカイブ一覧' }).getByRole('button', { name: '更新' }).click()

// 画面のフォームから画像をアップロードし、登録されたファイルの ID を返す。
// 画像はブラウザの canvas で作る（幅400px）
export async function uploadImage(page: Page, name: string): Promise<string> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.height = 300
    const context = canvas.getContext('2d')!
    context.fillStyle = 'teal'
    context.fillRect(0, 0, 400, 300)
    return canvas.toDataURL('image/png')
  })
  await uploadFile(page, name, Buffer.from(dataUrl.split(',')[1], 'base64'))

  const { files } = await (await page.request.get('/api/files')).json()
  const file = files.find((f: { originalName: string }) => f.originalName === name)
  expect(file).toBeDefined()
  return file.id
}

export async function uploadFile(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.locator('#file').setInputFiles({ name, mimeType: 'image/png', buffer })
  await page.getByRole('button', { name: 'アップロード', exact: true }).click()
  await expect(page.locator('#uploadResult')).toContainText('アップロード完了')
  await expect(fileItem(page, name)).toBeVisible()
}

// ファイルを選んでボタンを押し、結果の表示を返す
async function submitArchive(page: Page, names: string[], button: string, done: string): Promise<string> {
  for (const name of names) {
    await fileItem(page, name).getByRole('checkbox').check()
  }
  const result = page.locator('#archiveResult')
  // 前回の表示を読まないように空にしておく
  await result.evaluate((element) => (element.textContent = ''))
  await page.getByRole('button', { name: button }).click()
  await expect(result).toContainText(done)
  return (await result.textContent()) ?? ''
}

async function archiveByKey(page: Page, message: string): Promise<{ id: string; s3Key: string }> {
  const s3Key = message.match(/archives\/archive-[0-9a-f-]+\.zip/)![0]
  const { archives } = await (await page.request.get('/api/archives')).json()
  return { id: archives.find((a: { s3Key: string }) => a.s3Key === s3Key).id, s3Key }
}

export async function createArchive(page: Page, names: string[]) {
  const message = await submitArchive(page, names, 'ZIPアーカイブを作成', 'ジョブを投入しました')
  return archiveByKey(page, message)
}

export async function createDuplicateArchive(page: Page, names: string[]) {
  const message = await submitArchive(page, names, '2件同時投入（デバッグ用）', '2件のジョブを同時投入しました')
  const jobIds = message.match(/JobIDs: (\d+), (\d+)/)!.slice(1)
  return { ...(await archiveByKey(page, message)), jobIds }
}

// 「更新」を押しながら、一覧で完了になるのを待つ
export async function waitForCompletedOnPage(page: Page, s3Key: string): Promise<void> {
  await expect(async () => {
    await refreshArchives(page)
    await expect(archiveItem(page, s3Key)).toContainText('COMPLETED', { timeout: 2_000 })
  }).toPass({ timeout: 60_000 })
}

export const count = (text: string, needle: string) => text.split(needle).length - 1
