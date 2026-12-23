// THROWAWAY: a deliberately flaky test. Never merged.
import { test, expect } from '@playwright/test'

test('PLANTED: fails the first time, passes on a retry', async ({ page }) => {
  await page.goto('/')
  expect(test.info().retry, 'the first attempt always fails').toBeGreaterThan(0)
})
