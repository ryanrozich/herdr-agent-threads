// How long a test has when it names no limit of its own, in ms. bun's 5 s is less than a test that
// starts many programs or opens a long session takes on a machine with other work, and a test
// ended there goes on in the background, into the next one. This only ends a test that hangs.
// bun forgets a default set in one file (the preload included) at the next, so each file asks for
// it at its top: setDefaultTimeout(TEST_LIMIT_MS), or setup() of render-harness.js, which does.
// test/limits.test.js names a file that needs it and does not ask.
export const TEST_LIMIT_MS = 60000;
