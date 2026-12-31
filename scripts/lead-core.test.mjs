import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  cancel,
  claimNext,
  complete,
  emptyStore,
  enqueue,
  readStore,
  refreshMainCheckout,
  stackCommandArgs,
  summary,
  withStore,
  writeStore,
} from "./lead-core.mjs";

const LEAD = resolve("scripts/lead.mjs");
const BUN = process.versions.bun ? process.execPath : "bun";
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function git(cwd, args, allowFail = false) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: GIT_ENV });
  if (!allowFail && result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result;
}

function lead(cwd, args, allowFail = false) {
  const result = spawnSync(BUN, [LEAD, ...args], { cwd, encoding: "utf8", env: process.env });
  if (!allowFail && result.status !== 0) {
    throw new Error(
      `lead ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result;
}

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Origin bare repo + working clone with one committed base file. */
function initWithOrigin() {
  const dir = tempDir("noname-lead-");
  const origin = join(dir, "origin.git");
  const root = join(dir, "repo");
  mkdirSync(origin);
  mkdirSync(root);
  git(origin, ["init", "--bare", "-b", "main"]);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.email", "test@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, ["add", "README.md"]);
  git(root, ["commit", "-m", "base"]);
  git(root, ["remote", "add", "origin", origin]);
  git(root, ["push", "-u", "origin", "main"]);
  return { dir, origin, root, base: git(root, ["rev-parse", "HEAD"]).stdout.trim() };
}

function writeConfig(root, config) {
  mkdirSync(join(root, ".lead"), { recursive: true });
  writeFileSync(join(root, ".lead", "service.json"), `${JSON.stringify(config, null, 2)}\n`);
}

function stubConfig(overrides = {}) {
  return {
    protocol: 1,
    identity: { owner: "svc", run: "host-run" },
    ttlMinutes: 30,
    stateDir: ".dsh/control/lead",
    stack: { command: ["bun", "scripts/dev.mjs"] },
    merge: { push: true, autoStackRefresh: false, maxBatch: 5 },
    gate: {
      checkout: "../gate",
      setup: [],
      profiles: {
        merge: { steps: [["bun", "-e", "process.exit(0)"]] },
        wave: { steps: [["bun", "-e", "console.log('wave')"]] },
      },
    },
    actions: {
      echo: {
        command: [
          "bun",
          "-e",
          "console.log(process.env.LEAD_KIND + ':' + JSON.parse(process.env.LEAD_PAYLOAD).x)",
        ],
      },
    },
    ...overrides,
  };
}

test("queue lifecycle: enqueue, FIFO claim, complete, cancel, summary", () => {
  const store = emptyStore();
  const first = enqueue(store, {
    kind: "merge",
    payload: { branch: "lane/1" },
    owner: "a",
    run: "r",
  });
  const second = enqueue(store, { kind: "stack_ensure", payload: {}, owner: "b", run: "r" });
  assert.equal(first.status, "queued");
  assert.throws(() => enqueue(store, { kind: "nope" }), /unknown request kind/);
  assert.equal(summary(store).counts.queued, 2);

  const claimed = claimNext(store, 1000);
  assert.equal(claimed.id, first.id);
  assert.equal(claimed.status, "running");
  assert.equal(claimed.attempts, 1);
  assert.throws(() => cancel(store, first.id, "a/r"), /only a queued request/);
  assert.equal(cancel(store, second.id, "b/r").status, "cancelled");

  complete(store, first.id, { status: "done", result: { mergedSha: "abc" }, now: 2000 });
  assert.equal(store.requests[first.id].status, "done");
  assert.equal(store.requests[first.id].result.mergedSha, "abc");
  assert.equal(claimNext(store), null);
  assert.deepEqual(summary(store).counts, {
    queued: 0,
    running: 0,
    done: 1,
    failed: 0,
    blocked: 0,
    cancelled: 1,
  });
});

test("withStore serializes durable read-modify-write", () => {
  const dir = tempDir("noname-lead-store-");
  try {
    const file = join(dir, "requests.json");
    const first = withStore(file, (store) =>
      enqueue(store, { kind: "merge", payload: {}, owner: "a", run: "r" }),
    );
    const second = withStore(file, (store) =>
      enqueue(store, { kind: "merge", payload: {}, owner: "b", run: "r" }),
    );
    const loaded = readStore(file);
    assert.deepEqual(loaded.order, [first.id, second.id]);
    assert.equal(loaded.requests[second.id].status, "queued");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "refreshMainCheckout fast-forwards to origin/main and refuses dirty/ahead/branch states",
  { timeout: 120_000 },
  () => {
    const { dir, origin, root, base } = initWithOrigin();
    try {
      // A second clone pushes one commit to origin/main.
      const writer = join(dir, "writer");
      mkdirSync(writer);
      git(writer, ["clone", origin, "."]);
      git(writer, ["config", "user.email", "test@example.com"]);
      git(writer, ["config", "user.name", "Test"]);
      writeFileSync(join(writer, "next.txt"), "next\n");
      git(writer, ["add", "next.txt"]);
      git(writer, ["commit", "-m", "next"]);
      git(writer, ["push", "origin", "main"]);
      const originSha = git(writer, ["rev-parse", "HEAD"]).stdout.trim();
      assert.notEqual(originSha, base);

      const moved = refreshMainCheckout(root);
      assert.equal(moved.moved, true);
      assert.equal(moved.sha, originSha);
      assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), originSha);
      assert.equal(refreshMainCheckout(root).moved, false);

      // Source changes outside docs/.dsh are refused.
      writeFileSync(join(root, "README.md"), "modified\n");
      assert.throws(() => refreshMainCheckout(root), /changes outside docs\/.dsh/);
      git(root, ["checkout", "--", "README.md"]);

      // A local ahead commit is refused (must be pushed or reset).
      git(root, ["config", "user.email", "test@example.com"]);
      git(root, ["config", "user.name", "Test"]);
      git(root, ["config", "credential.helper", ""]);
      writeFileSync(join(root, "local.txt"), "local\n");
      git(root, ["add", "local.txt"]);
      git(root, ["commit", "-m", "local"]);
      assert.throws(() => refreshMainCheckout(root), /ahead of or diverged/);
      git(root, ["reset", "--hard", "HEAD~1"]);

      // Non-main branch is refused.
      git(root, ["checkout", "-b", "lane/feature"]);
      assert.throws(() => refreshMainCheckout(root), /must be on main/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "structured gate results: parsed JUnit for pass/fail, missing report fails closed, verify result attributes step",
  { timeout: 180_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      const PASS_XML =
        '<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.01"><testsuite name="unit"><testcase name="ok" classname="unit" file="ok.test.ts" assertions="1" /></testsuite></testsuites>';
      const FAIL_XML =
        '<testsuites name="bun test" tests="1" assertions="1" failures="1" skipped="0" time="0.01"><testsuite name="unit"><testcase name="bad" classname="unit" file="bad.test.ts" assertions="1"><failure type="AssertionError" message="expected 2 received 1" /></testcase></testsuite></testsuites>';
      const junitStep = (xml, exitCode) => {
        const code = `const fs=require("node:fs"); const p=process.env.LEAD_JUNIT_FILE; if(!p) process.exit(2); fs.mkdirSync(require("node:path").dirname(p),{"recursive":true}); fs.writeFileSync(p, ${JSON.stringify(xml)}); console.log("ran unit tests"); process.exit(${exitCode});`;
        return {
          name: "unit tests",
          command: ["bun", "-e", code],
          junit: true,
        };
      };
      const runWave = (step, envConfig = {}) => {
        writeConfig(
          root,
          stubConfig({
            gate: { checkout: "../gate", setup: [], profiles: { wave: { steps: [step] } } },
            ...envConfig,
          }),
        );
        const request = JSON.parse(lead(root, ["request", "--kind", "wave_gate", "--json"]).stdout);
        assert.equal(lead(root, ["serve", "--once"]).status, 0);
        return JSON.parse(lead(root, ["wait", request.request.id, "--json"]).stdout).request;
      };

      const pass = runWave(junitStep(PASS_XML, 0));
      assert.equal(pass.status, "done");
      assert.equal(pass.result.gates[0].junit.status, "parsed");
      assert.equal(pass.result.gates[0].junit.totals.tests, 1);
      assert.equal(pass.result.gates[0].junit.failedTests.length, 0);
      assert.ok(existsSync(pass.result.gates[0].logFile));
      assert.match(readFileSync(pass.result.gates[0].logFile, "utf8"), /ran unit tests/);

      const fail = runWave(junitStep(FAIL_XML, 1));
      assert.equal(fail.status, "failed");
      assert.equal(fail.result.failedStep, "unit tests");
      assert.equal(fail.result.failedTests[0].name, "bad");
      assert.equal(fail.result.failedTests[0].file, "bad.test.ts");
      assert.equal(fail.result.junitAvailable, true);
      assert.ok(existsSync(fail.result.logFile));

      const missing = runWave({
        name: "unit tests",
        command: ["bun", "-e", "process.exit(0)"],
        junit: true,
      });
      assert.equal(missing.status, "failed");
      assert.match(missing.error, /required JUnit report missing/);
      assert.equal(
        missing.result.missingReport,
        "required JUnit report missing: JUnit file was not created",
      );
      assert.equal(missing.result.junitAvailable, false);
      assert.equal(missing.result.junit.status, "missing");

      const verifyCode = `const fs=require("node:fs"); const p=process.env.LEAD_GATE_RESULT_FILE; if(!p) process.exit(2); fs.mkdirSync(require("node:path").dirname(p),{"recursive":true}); fs.writeFileSync(p, JSON.stringify({protocol:1,steps:[{name:"contracts",exitCode:0,durationMs:1},{name:"lint",exitCode:1,durationMs:2}],failedStep:"lint",failedExitCode:1,diagnostics:["packages/x.ts: error"],junitFile:process.env.LEAD_JUNIT_FILE??null})); console.log("verify failed"); process.exit(1);`;
      const verify = runWave({
        name: "verify",
        command: ["bun", "-e", verifyCode],
        junit: true,
        gateResult: true,
      });
      assert.equal(verify.status, "failed");
      assert.equal(verify.result.failedStep, "lint");
      assert.ok(verify.result.diagnostics.includes("packages/x.ts: error"));
      assert.match(verify.error, /verify → lint/);
      assert.doesNotMatch(verify.error, /JUnit report/);
      assert.ok(existsSync(verify.result.gateResultFile));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("stack command args name the script once and include ownership", () => {
  const base = ["bun", "scripts/dev.mjs"];
  for (const mode of ["ensure", "reset"]) {
    const args = stackCommandArgs(mode, "lead-service", "host");
    const fullArgs = [...base.slice(1), ...args];
    assert.equal(fullArgs.filter((arg) => arg === "scripts/dev.mjs").length, 1);
    assert.deepEqual(
      args,
      mode === "reset"
        ? ["reset", "--yes", "--owner", "lead-service", "--run", "host", "--json"]
        : [mode, "--owner", "lead-service", "--run", "host", "--json"],
    );
  }
});

// Regression guard (passes on parent b64e1beb): pins L169's production wiring in
// `lead.mjs` (`runCommand(base, stackCommand(mode))`) through a real `serve --once`, which the
// pure `stackCommandArgs` test alone did not cover.
test(
  "stack_refresh through the lead service passes the configured script once and no duplicated path",
  { timeout: 120_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      mkdirSync(join(root, ".dsh"), { recursive: true });
      writeFileSync(
        join(root, ".dsh", "stub-stack.mjs"),
        [
          'import { writeFileSync } from "node:fs";',
          'writeFileSync(new URL("./stack-argv.json", import.meta.url), JSON.stringify(process.argv.slice(2)));',
          'console.log(JSON.stringify({ stack: { state: "running", sha: "stub", generation: 9 } }));',
        ].join("\n"),
      );
      writeConfig(root, stubConfig({ stack: { command: ["bun", ".dsh/stub-stack.mjs"] } }));

      const request = JSON.parse(
        lead(root, ["request", "--kind", "stack_refresh", "--json"]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const done = JSON.parse(lead(root, ["wait", request.request.id, "--json"]).stdout);
      assert.equal(done.request.status, "done");
      assert.equal(done.request.result.mode, "ensure");
      assert.equal(done.request.result.stack.generation, 9);
      assert.deepEqual(JSON.parse(readFileSync(join(root, ".dsh", "stack-argv.json"), "utf8")), [
        "ensure",
        "--owner",
        "svc",
        "--run",
        "host-run",
        "--json",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "ensure starts one detached service; maintenance pauses dispatch and drain/resume work",
  { timeout: 180_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      writeConfig(root, stubConfig());
      const first = JSON.parse(lead(root, ["ensure", "--json"]).stdout);
      assert.equal(first.started, true);
      assert.equal(first.running, true);
      const second = JSON.parse(lead(root, ["ensure", "--json"]).stdout);
      assert.equal(second.started, false);
      assert.equal(second.pid, first.pid);

      spawnSync(BUN, ["-e", "await new Promise((resolve) => setTimeout(resolve, 400))"], {
        stdio: "ignore",
      });
      const running = JSON.parse(lead(root, ["status", "--json"]).stdout);
      assert.equal(running.service.running, true);
      assert.match(running.service.heartbeatAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(running.service.maintenance, false);

      const paused = JSON.parse(lead(root, ["pause", "--reason", "test", "--json"]).stdout);
      assert.equal(paused.maintenance, true);
      const created = JSON.parse(
        lead(root, ["request", "--kind", "echo", "--payload", '{"x":9}', "--json"]).stdout,
      );
      spawnSync(BUN, ["-e", "await new Promise((resolve) => setTimeout(resolve, 1300))"], {
        stdio: "ignore",
      });
      const held = JSON.parse(lead(root, ["status", "--json"]).stdout);
      assert.equal(held.queue.counts.queued, 1);
      assert.equal(held.queue.counts.done, 0);
      assert.equal(held.service.maintenance, true);

      const drained = JSON.parse(lead(root, ["drain", "--timeout", "2", "--json"]).stdout);
      assert.equal(drained.drained, true);
      assert.equal(drained.maintenance, true);
      lead(root, ["resume", "--json"]);
      const finished = JSON.parse(
        lead(root, ["wait", created.request.id, "--timeout", "10", "--json"]).stdout,
      );
      assert.equal(finished.request.status, "done");
      assert.equal(finished.request.phase, "done");
    } finally {
      lead(root, ["stop", "--json"], true);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "startup recovery reconciles interrupted merges and requeues stack actions",
  { timeout: 180_000 },
  () => {
    const { dir, origin, root, base } = initWithOrigin();
    try {
      mkdirSync(join(root, ".dsh"), { recursive: true });
      writeFileSync(
        join(root, ".dsh", "stub-stack.mjs"),
        'console.log(JSON.stringify({ stack: { state: "running", sha: "stub", generation: 5 } }));\n',
      );
      writeConfig(
        root,
        stubConfig({
          stack: { command: ["bun", ".dsh/stub-stack.mjs"] },
          merge: { push: true, autoStackRefresh: false },
        }),
      );
      git(root, ["checkout", "-b", "lane/recover"]);
      writeFileSync(join(root, "recover.txt"), "recover\n");
      git(root, ["add", "recover.txt"]);
      git(root, ["commit", "-m", "recover"]);
      const targetCommit = git(root, ["rev-parse", "HEAD"]).stdout.trim();
      git(root, ["checkout", "main"]);
      git(root, ["merge", "--no-ff", "--no-edit", "lane/recover"]);
      const mergedLocal = git(root, ["rev-parse", "HEAD"]).stdout.trim();

      const store = emptyStore();
      const mergeRequest = enqueue(store, {
        kind: "merge",
        payload: { branch: "lane/recover" },
        owner: "a",
        run: "r",
        requester: "sess-recover",
      });
      mergeRequest.status = "running";
      mergeRequest.phase = "pushing";
      mergeRequest.journal = {
        target: "lane/recover",
        targetCommit,
        base,
        mergedSha: mergedLocal,
      };
      writeStore(join(root, ".dsh", "control", "lead", "requests.json"), store);

      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const done = JSON.parse(lead(root, ["wait", mergeRequest.id, "--json"]).stdout);
      assert.equal(done.request.status, "done");
      assert.equal(done.request.result.pushed, true);
      assert.equal(
        git(origin, ["rev-parse", "refs/heads/main"]).stdout.trim(),
        done.request.result.mergedSha,
      );

      // An already-pushed merge is marked done without re-merging.
      const pushedStore = emptyStore();
      const pushed = enqueue(pushedStore, {
        kind: "merge",
        payload: { branch: "lane/recover" },
        owner: "a",
        run: "r",
        requester: "sess-recover",
      });
      pushed.status = "running";
      pushed.phase = "pushing";
      pushed.journal = {
        target: "lane/recover",
        targetCommit,
        base,
        mergedSha: done.request.result.mergedSha,
        gateResults: [{ command: "stub", exitCode: 0 }],
      };
      writeStore(join(root, ".dsh", "control", "lead", "requests.json"), pushedStore);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const recovered = JSON.parse(lead(root, ["wait", pushed.id, "--json"]).stdout);
      assert.equal(recovered.request.status, "done");
      assert.equal(recovered.request.result.recovered, true);
      assert.equal(recovered.request.result.pushed, true);

      // A running stack action is requeued and reprocessed on startup.
      const stackStore = emptyStore();
      const stackRequest = enqueue(stackStore, {
        kind: "stack_ensure",
        payload: {},
        owner: "a",
        run: "r",
        requester: "sess-recover",
      });
      stackRequest.status = "running";
      stackRequest.phase = "running";
      stackRequest.journal = { mode: "ensure", mainSha: done.request.result.mergedSha };
      writeStore(join(root, ".dsh", "control", "lead", "requests.json"), stackStore);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const stackDone = JSON.parse(lead(root, ["wait", stackRequest.id, "--json"]).stdout);
      assert.equal(stackDone.request.status, "done");
      assert.equal(stackDone.request.result.mode, "ensure");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "CLI protocol: request → serve --once → wait; cancel and unknown kind; protocol check",
  { timeout: 120_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      writeConfig(root, stubConfig());
      const request = lead(root, [
        "request",
        "--kind",
        "echo",
        "--payload",
        '{"x":1}',
        "--owner",
        "agent-a",
        "--run",
        "run-1",
        "--requester",
        "sess-1",
        "--json",
      ]);
      const created = JSON.parse(request.stdout);
      assert.equal(created.protocol, 1);
      assert.equal(created.request.status, "queued");
      assert.equal(created.request.requester, "sess-1");

      const serve = lead(root, ["serve", "--once"]);
      assert.equal(serve.status, 0);
      const waited = JSON.parse(lead(root, ["wait", created.request.id, "--json"]).stdout);
      assert.equal(waited.protocol, 1);
      assert.equal(waited.request.status, "done");
      assert.equal(waited.request.result.exitCode, 0);
      assert.match(waited.request.result.stdout, /echo:1/);

      const status = JSON.parse(lead(root, ["status", "--json"]).stdout);
      assert.equal(status.protocol, 1);
      assert.equal(status.queue.counts.done, 1);
      assert.equal(status.service.running, false);
      const mine = JSON.parse(lead(root, ["status", "--requester", "sess-1", "--json"]).stdout);
      assert.equal(mine.requester, "sess-1");
      assert.equal(mine.requests.length, 1);
      assert.equal(mine.requests[0].id, created.request.id);
      const written = JSON.parse(lead(root, ["status", "--write-doc", "--json"]).stdout);
      assert.match(written.statusDoc, /COORDINATION-STATUS\.md$/);
      const doc = readFileSync(written.statusDoc, "utf8");
      assert.match(doc, /Generated from host state by the lead service/);
      assert.match(doc, /## Request queue/);

      const unknown = lead(root, ["request", "--kind", "nope", "--json"], true);
      assert.equal(unknown.status, 2);
      assert.match(JSON.parse(unknown.stdout).error, /unknown request kind/);

      // Cancelled queued request is skipped by the service.
      const cancelled = JSON.parse(
        lead(root, ["request", "--kind", "echo", "--payload", '{"x":2}', "--json"]).stdout,
      );
      const cancelResult = JSON.parse(
        lead(root, ["cancel", cancelled.request.id, "--json"]).stdout,
      );
      assert.equal(cancelResult.request.status, "cancelled");
      lead(root, ["serve", "--once"]);

      const queued = JSON.parse(
        lead(root, ["request", "--kind", "echo", "--payload", '{"x":3}', "--json"]).stdout,
      );
      lead(root, ["serve", "--once"]);
      assert.equal(
        JSON.parse(lead(root, ["wait", queued.request.id, "--json"]).stdout).request.status,
        "done",
      );

      const waiting = JSON.parse(
        lead(root, ["request", "--kind", "echo", "--payload", '{"x":4}', "--json"]).stdout,
      );
      const timeout = lead(
        root,
        ["wait", waiting.request.id, "--timeout", "0.3", "--poll", "50", "--json"],
        true,
      );
      assert.equal(timeout.status, 1);
      assert.match(JSON.parse(timeout.stdout).error, /wait timed out/);

      // Protocol mismatch is rejected before any request is handled.
      writeConfig(root, { ...stubConfig(), protocol: 2 });
      const mismatch = lead(root, ["status", "--json"], true);
      assert.equal(mismatch.status, 4);
      assert.match(JSON.parse(mismatch.stdout).error, /unsupported service protocol/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "stack_ensure refreshes main and runs the configured stack command; reset requires confirm",
  { timeout: 120_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      writeConfig(
        root,
        stubConfig({
          stack: {
            command: [
              "bun",
              "-e",
              "console.log(JSON.stringify({ stack: { state: 'running', sha: 'stub', generation: 7 } }))",
            ],
          },
        }),
      );
      const ensure = JSON.parse(lead(root, ["request", "--kind", "stack_ensure", "--json"]).stdout);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const done = JSON.parse(lead(root, ["wait", ensure.request.id, "--json"]).stdout);
      assert.equal(done.request.status, "done");
      assert.equal(done.request.result.mode, "ensure");
      assert.equal(done.request.result.stack.generation, 7);
      assert.ok(done.request.result.logFile, "stack command records its full log path");
      assert.match(readFileSync(done.request.result.logFile, "utf8"), /"generation":7/);

      const reset = JSON.parse(lead(root, ["request", "--kind", "stack_reset", "--json"]).stdout);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const failed = JSON.parse(lead(root, ["wait", reset.request.id, "--json"]).stdout);
      assert.equal(failed.request.status, "failed");
      assert.match(failed.request.error, /confirm/);

      const confirmed = JSON.parse(
        lead(root, ["request", "--kind", "stack_reset", "--payload", '{"confirm":true}', "--json"])
          .stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const resetDone = JSON.parse(lead(root, ["wait", confirmed.request.id, "--json"]).stdout);
      assert.equal(resetDone.request.status, "done");
      assert.equal(resetDone.request.result.mode, "reset");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

function branchWithFile(root, branch, file, content, baseBranch = "main") {
  git(root, ["checkout", "-b", branch, baseBranch]);
  writeFileSync(join(root, file), content);
  git(root, ["add", file]);
  git(root, ["commit", "-m", branch]);
  const sha = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  git(root, ["checkout", baseBranch]);
  return sha;
}

test(
  "merge train batches ready merges, runs the merge profile once, and pushes atomically",
  { timeout: 180_000 },
  () => {
    const { dir, origin, root } = initWithOrigin();
    try {
      writeConfig(
        root,
        stubConfig({
          gate: {
            checkout: "../gate",
            setup: [],
            profiles: { merge: { steps: [["bun", "-e", "process.exit(0)"]] } },
          },
        }),
      );
      branchWithFile(root, "lane/a", "a.txt", "a\n");
      branchWithFile(root, "lane/b", "b.txt", "b\n");
      const first = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/a"}', "--json"])
          .stdout,
      );
      const second = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/b"}', "--json"])
          .stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const doneA = JSON.parse(lead(root, ["wait", first.request.id, "--json"]).stdout);
      const doneB = JSON.parse(lead(root, ["wait", second.request.id, "--json"]).stdout);
      assert.equal(doneA.request.status, "done");
      assert.equal(doneB.request.status, "done");
      assert.equal(doneA.request.result.batchSize, 2);
      assert.equal(doneA.request.result.mergedSha, doneB.request.result.mergedSha);
      assert.equal(doneA.request.result.gates.length, 1);
      assert.ok(doneA.request.result.gates[0].logFile, "gate step records its full log path");
      assert.match(readFileSync(doneA.request.result.gates[0].logFile, "utf8"), /# exitCode: 0/);
      assert.equal(doneA.request.journal.logFiles.length, 1);
      assert.equal(
        git(origin, ["rev-parse", "refs/heads/main"]).stdout.trim(),
        doneA.request.result.mergedSha,
      );
      assert.equal(git(origin, ["cat-file", "-e", "refs/heads/main:a.txt"]).status, 0);
      assert.equal(git(origin, ["cat-file", "-e", "refs/heads/main:b.txt"]).status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "merge train splits a failing batch, lands the good merge and fails the bad one",
  { timeout: 180_000 },
  () => {
    const { dir, origin, root } = initWithOrigin();
    try {
      writeConfig(
        root,
        stubConfig({
          gate: {
            checkout: "../gate",
            setup: [],
            profiles: {
              merge: {
                steps: [
                  ["bun", "-e", "process.exit(require('node:fs').existsSync('bad.txt') ? 1 : 0)"],
                ],
              },
            },
          },
        }),
      );
      branchWithFile(root, "lane/good", "good.txt", "good\n");
      branchWithFile(root, "lane/bad", "bad.txt", "bad\n");
      const good = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/good"}', "--json"])
          .stdout,
      );
      const bad = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/bad"}', "--json"])
          .stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const doneGood = JSON.parse(lead(root, ["wait", good.request.id, "--json"]).stdout);
      const doneBad = JSON.parse(lead(root, ["wait", bad.request.id, "--json"]).stdout);
      assert.equal(doneGood.request.status, "done");
      assert.equal(doneGood.request.result.batchSize, 1);
      assert.equal(doneBad.request.status, "failed");
      assert.match(doneBad.request.error, /gate profile merge failed/);
      const failedGate = doneBad.request.journal.gateResults.at(-1);
      assert.ok(failedGate.logFile, "failed gate step records its full log path");
      assert.match(readFileSync(failedGate.logFile, "utf8"), /# exitCode: 1/);
      assert.ok(doneBad.request.journal.logFiles.includes(failedGate.logFile));
      assert.equal(git(origin, ["cat-file", "-e", "refs/heads/main:good.txt"]).status, 0);
      assert.notEqual(git(origin, ["cat-file", "-e", "refs/heads/main:bad.txt"], true).status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "action failures keep complete stdout and stderr logs beyond the error tail",
  { timeout: 120_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      mkdirSync(join(root, ".dsh"), { recursive: true });
      writeFileSync(
        join(root, ".dsh", "noisy.mjs"),
        [
          "process.stdout.write('STDOUT-START-' + 'x'.repeat(12000) + '-STDOUT-END');",
          "process.stderr.write('STDERR-START-' + 'y'.repeat(9000) + '-STDERR-END');",
          "process.exit(7);",
          "",
        ].join("\n"),
      );
      writeConfig(
        root,
        stubConfig({
          actions: {
            noisy: { command: ["bun", ".dsh/noisy.mjs"] },
          },
        }),
      );
      const created = JSON.parse(lead(root, ["request", "--kind", "noisy", "--json"]).stdout);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const failed = JSON.parse(lead(root, ["wait", created.request.id, "--json"]).stdout);
      assert.equal(failed.request.status, "failed");
      assert.match(failed.request.error, /action noisy failed \(exit 7\)/);
      const logFile = failed.request.journal.lastLogFile;
      assert.ok(logFile, "failed command records its last log path");
      assert.ok(failed.request.journal.logFiles.includes(logFile));
      const text = readFileSync(logFile, "utf8");
      assert.match(text, /STDOUT-START-/);
      assert.match(text, /-STDOUT-END/);
      assert.match(text, /STDERR-START-/);
      assert.match(text, /-STDERR-END/);
      assert.ok(text.length > 20000, "full output is retained rather than the 4 KB error tail");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "merge train bounces a conflicting merge while the independent merge lands",
  { timeout: 180_000 },
  () => {
    const { dir, origin, root } = initWithOrigin();
    try {
      writeConfig(root, stubConfig());
      git(root, ["checkout", "-b", "lane/a"]);
      writeFileSync(join(root, "shared.txt"), "from a\n");
      git(root, ["add", "shared.txt"]);
      git(root, ["commit", "-m", "a"]);
      git(root, ["checkout", "main"]);
      git(root, ["checkout", "-b", "lane/b", "lane/a~1"]);
      writeFileSync(join(root, "shared.txt"), "from b\n");
      git(root, ["add", "shared.txt"]);
      git(root, ["commit", "-m", "b"]);
      git(root, ["checkout", "main"]);
      const a = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/a"}', "--json"])
          .stdout,
      );
      const b = JSON.parse(
        lead(root, ["request", "--kind", "merge", "--payload", '{"branch":"lane/b"}', "--json"])
          .stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const doneA = JSON.parse(lead(root, ["wait", a.request.id, "--json"]).stdout);
      const doneB = JSON.parse(lead(root, ["wait", b.request.id, "--json"]).stdout);
      assert.equal(doneA.request.status, "done");
      assert.equal(doneB.request.status, "blocked");
      assert.match(doneB.request.error, /merge conflict/);
      assert.equal(git(origin, ["show", "refs/heads/main:shared.txt"]).stdout.trim(), "from a");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "wave_gate runs the wave profile once and reuses cached evidence by tree and config",
  { timeout: 180_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      const counter = join(dir, "wave-count.txt");
      writeConfig(
        root,
        stubConfig({
          gate: {
            checkout: "../gate",
            setup: [],
            profiles: {
              wave: {
                steps: [
                  [
                    "bun",
                    "-e",
                    `require('node:fs').appendFileSync(${JSON.stringify(counter)}, 'x')`,
                  ],
                ],
              },
            },
          },
        }),
      );
      const first = JSON.parse(lead(root, ["request", "--kind", "wave_gate", "--json"]).stdout);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const done = JSON.parse(lead(root, ["wait", first.request.id, "--json"]).stdout);
      assert.equal(done.request.status, "done");
      assert.equal(done.request.result.profile, "wave");
      assert.equal(done.request.result.cached, false);
      assert.equal(readFileSync(counter, "utf8"), "x");
      const second = JSON.parse(lead(root, ["request", "--kind", "wave_gate", "--json"]).stdout);
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const cached = JSON.parse(lead(root, ["wait", second.request.id, "--json"]).stdout);
      assert.equal(cached.request.status, "done");
      assert.equal(cached.request.result.cached, true);
      assert.equal(readFileSync(counter, "utf8"), "x");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "merge train defers gate and stack requests while a walk window is active",
  { timeout: 180_000 },
  () => {
    const { dir, origin, root } = initWithOrigin();
    try {
      writeConfig(root, stubConfig());
      branchWithFile(root, "lane/walk-defer", "defer.txt", "defer\n");
      const merge = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "merge",
          "--payload",
          '{"branch":"lane/walk-defer"}',
          "--json",
        ]).stdout,
      );
      const windowFile = join(root, ".dsh", "control", "lead", "walk-window.json");
      mkdirSync(join(root, ".dsh", "control", "lead"), { recursive: true });
      writeFileSync(
        windowFile,
        JSON.stringify({
          session: "WS-ACTIVE",
          requester: "sess-walker",
          ids: ["W-1"],
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }),
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const held = JSON.parse(lead(root, ["status", "--json"]).stdout);
      assert.equal(held.queue.counts.queued, 1);
      assert.equal(held.queue.counts.done, 0);
      const originBefore = git(origin, ["rev-parse", "refs/heads/main"]).stdout.trim();
      assert.equal(held.stack, null);
      rmSync(windowFile, { force: true });
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const done = JSON.parse(lead(root, ["wait", merge.request.id, "--json"]).stdout);
      assert.equal(done.request.status, "done");
      assert.notEqual(git(origin, ["rev-parse", "refs/heads/main"]).stdout.trim(), originBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "walk window: one active claim, requester-bound completion, expiry releases the window",
  { timeout: 180_000 },
  () => {
    const { dir, root } = initWithOrigin();
    try {
      writeConfig(
        root,
        stubConfig({
          walkWindowMinutes: 30,
          stack: { command: ["bun", ".dsh/stub-stack.mjs"] },
        }),
      );
      mkdirSync(join(root, ".dsh"), { recursive: true });
      writeFileSync(
        join(root, ".dsh", "stub-stack.mjs"),
        [
          "const args = process.argv.slice(2);",
          "const at = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : null; };",
          'if (args[0] === "walk" && args[1] === "claim") {',
          '  const ids = args[2].split(",");',
          '  console.log(JSON.stringify({ file: "walks.json", session: { id: "WS-TEST-001", executor: { owner: at("--owner"), run: at("--run") }, dshSessionId: at("--executor-session"), browserTabId: at("--browser-tab"), stackSha: "abc123", stackGeneration: 3, status: "claimed" }, walks: ids.map((id) => ({ id, status: "claimed" })) }));',
          '} else if (args[0] === "walk" && args[1] === "complete") {',
          '  const ids = args[2].split(",");',
          '  console.log(JSON.stringify({ file: "walks.json", session: { id: at("--session"), status: "completed" }, walks: ids.map((id) => ({ id, status: at("--result") })) }));',
          "} else {",
          '  console.log(JSON.stringify({ stack: { state: "running", sha: "abc123", generation: 3 } }));',
          "}",
          "",
        ].join("\n"),
      );

      const claim = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_claim",
          "--payload",
          '{"ids":["W-20261230-001"],"browserTab":"tab-7"}',
          "--requester",
          "sess-1",
          "--owner",
          "agent-a",
          "--run",
          "run-1",
          "--json",
        ]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const claimed = JSON.parse(lead(root, ["wait", claim.request.id, "--json"]).stdout);
      assert.equal(claimed.request.status, "done");
      assert.equal(claimed.request.result.walkWindow.session, "WS-TEST-001");
      assert.equal(claimed.request.result.walkWindow.requester, "sess-1");
      assert.equal(claimed.request.result.walkWindow.stackSha, "abc123");

      const second = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_claim",
          "--payload",
          '{"ids":["W-20261230-002"]}',
          "--requester",
          "sess-2",
          "--json",
        ]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const blocked = JSON.parse(lead(root, ["wait", second.request.id, "--json"]).stdout);
      assert.equal(blocked.request.status, "blocked");
      assert.match(blocked.request.error, /walk window is active/);

      const wrong = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_complete",
          "--payload",
          '{"result":"passed","evidence":"evidence/w1.md"}',
          "--requester",
          "sess-2",
          "--json",
        ]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const wrongResult = JSON.parse(lead(root, ["wait", wrong.request.id, "--json"]).stdout);
      assert.equal(wrongResult.request.status, "blocked");
      assert.match(wrongResult.request.error, /belongs to requester sess-1/);

      const complete = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_complete",
          "--payload",
          '{"result":"passed","evidence":"evidence/w1.md"}',
          "--requester",
          "sess-1",
          "--json",
        ]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const completed = JSON.parse(lead(root, ["wait", complete.request.id, "--json"]).stdout);
      assert.equal(completed.request.status, "done");
      assert.equal(completed.request.result.walkWindowClosed, true);
      assert.equal(JSON.parse(lead(root, ["status", "--json"]).stdout).walkWindow, null);

      // A short window expires; a late completion is refused and a fresh claim works.
      writeConfig(
        root,
        stubConfig({
          walkWindowMinutes: 0.002,
          stack: { command: ["bun", ".dsh/stub-stack.mjs"] },
        }),
      );
      const expiring = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_claim",
          "--payload",
          '{"ids":["W-20261230-003"]}',
          "--requester",
          "sess-3",
          "--json",
        ]).stdout,
      );
      lead(root, ["serve", "--once"]);
      assert.equal(
        JSON.parse(lead(root, ["wait", expiring.request.id, "--json"]).stdout).request.status,
        "done",
      );
      // wait for the 120 ms window to expire before completing
      spawnSync(BUN, ["-e", "await new Promise((resolve) => setTimeout(resolve, 200))"], {
        stdio: "ignore",
      });
      const late = JSON.parse(
        lead(root, [
          "request",
          "--kind",
          "walk_complete",
          "--payload",
          '{"result":"passed","evidence":"evidence/w3.md"}',
          "--requester",
          "sess-3",
          "--json",
        ]).stdout,
      );
      assert.equal(lead(root, ["serve", "--once"]).status, 0);
      const lateResult = JSON.parse(lead(root, ["wait", late.request.id, "--json"]).stdout);
      assert.notEqual(lateResult.request.status, "done");
      assert.match(lateResult.request.error, /no active walk window/);
      assert.equal(JSON.parse(lead(root, ["status", "--json"]).stdout).walkWindow, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
