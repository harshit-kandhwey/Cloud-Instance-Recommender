// Runs Node child processes a few at a time, for run-all.js and syntax-check.js.
// A job fails unless its process exits 0 by itself inside its time limit, so a
// crash, a kill, a hang or a spawn error can never read as a pass.
const { spawn } = require("child_process");
const os = require("os");

// Past this a job is printing without end; fail it before it exhausts memory.
const MAX_OUTPUT_CHARS = 10 * 1024 * 1024;

/**
 * @typedef {{ args: string[], timeoutMs: number }} Job
 * @typedef {{ ok: boolean, why: string, stdout: string, stderr: string, ms: number }} Result
 */

/** CIR_TEST_JOBS when set, else one per core up to 8. 1 runs everything in series. */
function jobLimit() {
  const raw = process.env.CIR_TEST_JOBS;
  if (raw === undefined || raw === "") {
    return Math.min(8, os.availableParallelism());
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`CIR_TEST_JOBS must be a whole number >= 1, got "${raw}"`);
  }
  return n;
}

/**
 * @param {Job} job
 * @returns {Promise<Result>}
 */
function runOne({ args, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { stdout: "", stderr: "" };
    let why = "";
    let done = false;
    const stop = (reason) => {
      why = why || reason;
      child.kill("SIGKILL");
      // A grandchild can hold the pipes open, and "close" waits for them.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(
      () => stop(`timed out after ${timeoutMs}ms`),
      timeoutMs,
    );
    for (const stream of /** @type {const} */ (["stdout", "stderr"])) {
      child[stream].setEncoding("utf8");
      child[stream].on("data", (chunk) => {
        if (out[stream].length < MAX_OUTPUT_CHARS) out[stream] += chunk;
        else stop(`more than ${MAX_OUTPUT_CHARS} characters of output`);
      });
    }
    const finish = (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const ok = !why && code === 0;
      if (!ok && !why) why = signal ? `killed by ${signal}` : `exit ${code}`;
      resolve({ ok, why, ...out, ms: Date.now() - started });
    };
    child.on("error", (e) => {
      why = why || `could not start: ${e.message}`;
      finish(null, null);
    });
    child.on("close", finish);
  });
}

/**
 * Starts jobs in array order, at most `limit` at once. `onResult` is called in
 * array order too, whatever order they finish in, so output never interleaves.
 *
 * @param {Job[]} jobs
 * @param {number} limit
 * @param {(result: Result, index: number) => void} [onResult]
 * @returns {Promise<Result[]>}
 */
async function runPool(jobs, limit, onResult = () => {}) {
  /** @type {Result[]} */
  const results = new Array(jobs.length);
  let next = 0;
  let reported = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await runOne(jobs[i]);
      while (results[reported]) onResult(results[reported], reported++);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, worker),
  );
  return results;
}

module.exports = { jobLimit, runPool };
