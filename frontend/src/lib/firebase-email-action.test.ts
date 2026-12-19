import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const tsAliasHookSource = `
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const srcDir = ${JSON.stringify(srcDir)};
const require = createRequire(${JSON.stringify(path.join(srcDir, "..", "package.json"))});
const ts = require("typescript");

function resolveCandidate(base) {
  for (const candidate of [base + ".ts", base + ".tsx", base + ".js", base]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const resolved = resolveCandidate(path.join(srcDir, specifier.slice(2)));
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.startsWith("file:") &&
    !path.extname(specifier)
  ) {
    const parentFile = fileURLToPath(context.parentURL);
    if (parentFile.startsWith(srcDir)) {
      const resolved = resolveCandidate(path.resolve(path.dirname(parentFile), specifier));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".ts")) {
    const filePath = fileURLToPath(url);
    if (filePath.startsWith(srcDir)) {
      const source = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: outputText,
        shortCircuit: true,
      };
    }
  }
  return nextLoad(url, context);
}
`;

register(
  `data:text/javascript,${encodeURIComponent(tsAliasHookSource)}`,
  import.meta.url,
);

const {
  applyInitialEmailActionResult,
  applyPasswordResetFailure,
  clearRetryableSubmitError,
  createInitialEmailActionState,
  executeFirebaseEmailAction,
  getEmailActionViewModel,
  parseFirebaseEmailAction,
  runEmailActionOnce,
  validateContinueUrl,
} = await import("./firebase-email-action");

describe("Firebase email action continueUrl validation", () => {
  it("allows relative and same-origin URLs", () => {
    assert.equal(
      validateContinueUrl("/login?verified=1", "https://swepack.vercel.app"),
      "/login?verified=1",
    );
    assert.equal(
      validateContinueUrl(
        "https://swepack-preview.vercel.app/login?from=email",
        "https://swepack-preview.vercel.app",
      ),
      "/login?from=email",
    );
  });

  it("allows approved cross-origin SWEPack domains and ignores untrusted origins", () => {
    assert.equal(
      validateContinueUrl(
        "https://swepack-preview.vercel.app/login",
        "https://swepack.vercel.app",
      ),
      "https://swepack-preview.vercel.app/login",
    );
    assert.equal(
      validateContinueUrl(
        "https://swepack.vercel.app/login",
        "https://swepack-preview.vercel.app",
      ),
      "https://swepack.vercel.app/login",
    );
  });

  it("allows configured NEXT_PUBLIC_APP_URL and NEXT_PUBLIC_FRONTEND_URL origins when safe", () => {
    const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;
    const prevFrontendUrl = process.env.NEXT_PUBLIC_FRONTEND_URL;
    try {
      process.env.NEXT_PUBLIC_APP_URL = "https://app.swepack.dev/login";
      process.env.NEXT_PUBLIC_FRONTEND_URL = "https://staging.swepack.dev";

      assert.equal(
        validateContinueUrl(
          "https://app.swepack.dev/collections?new=1",
          "https://swepack.vercel.app",
        ),
        "https://app.swepack.dev/collections?new=1",
      );
      assert.equal(
        validateContinueUrl(
          "https://staging.swepack.dev/login",
          "https://swepack.vercel.app",
        ),
        "https://staging.swepack.dev/login",
      );

      // Unsafe configured values must not weaken validation
      process.env.NEXT_PUBLIC_APP_URL = "http://insecure.swepack.dev";
      process.env.NEXT_PUBLIC_FRONTEND_URL = "https://user:pass@evil.com";
      assert.equal(
        validateContinueUrl(
          "http://insecure.swepack.dev/login",
          "https://swepack.vercel.app",
        ),
        null,
      );
      assert.equal(
        validateContinueUrl(
          "https://evil.com/login",
          "https://swepack.vercel.app",
        ),
        null,
      );
    } finally {
      if (prevAppUrl === undefined) {
        delete process.env.NEXT_PUBLIC_APP_URL;
      } else {
        process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
      }
      if (prevFrontendUrl === undefined) {
        delete process.env.NEXT_PUBLIC_FRONTEND_URL;
      } else {
        process.env.NEXT_PUBLIC_FRONTEND_URL = prevFrontendUrl;
      }
    }
  });

  it("handles localhost and 127.0.0.1 HTTP origins safely", () => {
    assert.equal(
      validateContinueUrl("http://localhost:3000/login?verified=1", "http://localhost:3000"),
      "/login?verified=1",
    );
    assert.equal(
      validateContinueUrl("http://127.0.0.1:3000/login", "http://127.0.0.1:3000"),
      "/login",
    );
    assert.equal(
      validateContinueUrl("http://localhost:3000/login", "https://swepack.vercel.app"),
      null,
    );
    assert.equal(
      validateContinueUrl("http://localhost:3001/login", "http://localhost:3000"),
      null,
    );
    assert.equal(
      validateContinueUrl("http://evil.localhost/login", "http://localhost:3000"),
      null,
    );
  });

  it("rejects untrusted hosts, protocol-relative paths, userinfo, control characters, and unsafe schemes", () => {
    const currentOrigin = "https://swepack.vercel.app";
    for (const malicious of [
      "https://evil.com/login",
      "https://swepack.vercel.app.evil.com/login",
      "http://swepack.vercel.app/login",
      "http://swepack-preview.vercel.app/login",
      "//evil.com/login",
      "/\\evil.com/login",
      "\nhttps://swepack.vercel.app/login",
      "\t/login",
      "JAVASCRIPT:alert(1)",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://swepack.vercel.app@evil.com/login",
    ]) {
      assert.equal(
        validateContinueUrl(malicious, currentOrigin),
        null,
        `expected ${malicious} to be rejected`,
      );
    }

    assert.equal(validateContinueUrl(null, currentOrigin), null);
    assert.equal(validateContinueUrl("   ", currentOrigin), null);
    assert.equal(
      validateContinueUrl("/login", "http://insecure.example.com"),
      null,
    );
    assert.equal(
      validateContinueUrl(
        "https://SWEPACK-PREVIEW.VERCEL.APP/login",
        currentOrigin,
      ),
      "https://swepack-preview.vercel.app/login",
    );
  });
});

describe("Firebase email action parsing and execution", () => {
  it("handles mode=verifyEmail using applyActionCode and preserves validated continueUrl", async () => {
    const appliedCodes: string[] = [];
    const verifiedResetCodes: string[] = [];

    const parsed = parseFirebaseEmailAction(
      "?mode=verifyEmail&oobCode=verify-code-123&continueUrl=https%3A%2F%2Fswepack-preview.vercel.app%2Flogin",
      "",
      "https://swepack.vercel.app",
    );

    const result = await executeFirebaseEmailAction(parsed, {
      applyActionCode: async (code) => {
        appliedCodes.push(code);
      },
      verifyPasswordResetCode: async (code) => {
        verifiedResetCodes.push(code);
        return "user@example.com";
      },
    });

    assert.deepEqual(appliedCodes, ["verify-code-123"]);
    assert.deepEqual(verifiedResetCodes, []);
    assert.deepEqual(result, {
      ok: true,
      mode: "verifyEmail",
      message: "Your email address has been verified. You can now sign in.",
      continueUrl: "https://swepack-preview.vercel.app/login",
    });
  });

  it("handles mode=resetPassword using verifyPasswordResetCode and strips unsafe continueUrl", async () => {
    const appliedCodes: string[] = [];
    const verifiedResetCodes: string[] = [];

    const parsed = parseFirebaseEmailAction(
      "?mode=resetPassword&oobCode=reset-code-456&continueUrl=https%3A%2F%2Fevil.com%2Fphish",
      "",
      "https://swepack.vercel.app",
    );

    const result = await executeFirebaseEmailAction(parsed, {
      applyActionCode: async (code) => {
        appliedCodes.push(code);
      },
      verifyPasswordResetCode: async (code) => {
        verifiedResetCodes.push(code);
        return "user@example.com";
      },
    });

    assert.deepEqual(appliedCodes, []);
    assert.deepEqual(verifiedResetCodes, ["reset-code-456"]);
    assert.deepEqual(result, {
      ok: true,
      mode: "resetPassword",
      actionCode: "reset-code-456",
      continueUrl: null,
    });
  });

  it("preserves legacy hash token password reset handling", async () => {
    const parsed = parseFirebaseEmailAction(
      "",
      "#token=legacy-reset-token",
      "https://swepack.vercel.app",
    );

    const result = await executeFirebaseEmailAction(parsed, {
      applyActionCode: async () => {
        throw new Error("should not call applyActionCode");
      },
      verifyPasswordResetCode: async () => {
        throw new Error("should not call verifyPasswordResetCode");
      },
    });

    assert.deepEqual(result, {
      ok: true,
      mode: "legacyReset",
      token: "legacy-reset-token",
      continueUrl: null,
    });
  });

  it("handles missing, whitespace-only, and unsupported action codes without invoking Firebase", async () => {
    let calls = 0;
    const handlers = {
      applyActionCode: async () => {
        calls += 1;
      },
      verifyPasswordResetCode: async () => {
        calls += 1;
      },
    };

    const missingVerify = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("?mode=verifyEmail", "", "https://swepack.vercel.app"),
      handlers,
    );
    assert.equal(missingVerify.ok, false);
    assert.equal(missingVerify.mode, "verifyEmail");
    assert.match(missingVerify.message, /missing its verification code/i);

    const blankVerifyCode = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=%20%20",
        "",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(blankVerifyCode.ok, false);
    assert.equal(blankVerifyCode.mode, "verifyEmail");
    assert.match(blankVerifyCode.message, /missing its verification code/i);

    const missingReset = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("?mode=resetPassword", "", "https://swepack.vercel.app"),
      handlers,
    );
    assert.equal(missingReset.ok, false);
    assert.equal(missingReset.mode, "resetPassword");
    assert.match(missingReset.message, /missing its reset code/i);

    const unsupportedMode = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=recoverEmail&oobCode=abc",
        "",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(unsupportedMode.ok, false);
    assert.equal(unsupportedMode.mode, "unsupported");
    assert.match(unsupportedMode.message, /not supported/i);

    const missingMode = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("?oobCode=abc", "", "https://swepack.vercel.app"),
      handlers,
    );
    assert.equal(missingMode.ok, false);
    assert.equal(missingMode.mode, "unsupported");
    assert.match(missingMode.message, /missing its action mode/i);

    const blankLegacyToken = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("", "#token=%20%20", "https://swepack.vercel.app"),
      handlers,
    );
    assert.equal(blankLegacyToken.ok, false);
    assert.equal(blankLegacyToken.mode, "resetPassword");
    assert.match(blankLegacyToken.message, /missing its token/i);

    const missingToken = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("", "", "https://swepack.vercel.app"),
      handlers,
    );
    assert.equal(missingToken.ok, false);
    assert.equal(missingToken.mode, "resetPassword");
    assert.match(missingToken.message, /missing its token/i);

    assert.equal(calls, 0);
  });

  it("rejects duplicate or ambiguous query and hash parameters without invoking Firebase", async () => {
    let calls = 0;
    const handlers = {
      applyActionCode: async () => {
        calls += 1;
      },
      verifyPasswordResetCode: async () => {
        calls += 1;
      },
    };

    const duplicateModeEmpty = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=&mode=resetPassword&oobCode=abc",
        "",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(duplicateModeEmpty.ok, false);
    assert.equal(duplicateModeEmpty.mode, "unsupported");
    assert.match(duplicateModeEmpty.message, /duplicate or ambiguous/i);

    const conflictingModes = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&mode=resetPassword&oobCode=abc",
        "",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(conflictingModes.ok, false);
    assert.equal(conflictingModes.mode, "unsupported");
    assert.match(conflictingModes.message, /duplicate or ambiguous/i);

    const duplicateOobCode = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=first&oobCode=second",
        "",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(duplicateOobCode.ok, false);
    assert.equal(duplicateOobCode.mode, "unsupported");
    assert.match(duplicateOobCode.message, /duplicate or ambiguous/i);

    const duplicateLegacyToken = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "",
        "#token=one&token=two",
        "https://swepack.vercel.app",
      ),
      handlers,
    );
    assert.equal(duplicateLegacyToken.ok, false);
    assert.equal(duplicateLegacyToken.mode, "resetPassword");
    assert.match(duplicateLegacyToken.message, /duplicate or ambiguous/i);

    const duplicateContinueUrl = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=ok&continueUrl=https%3A%2F%2Fevil.com&continueUrl=%2Flogin",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {},
      },
    );
    assert.equal(duplicateContinueUrl.ok, true);
    assert.equal(duplicateContinueUrl.continueUrl, null);

    assert.equal(calls, 0);
  });

  it("maps expired, invalid, disabled, user-not-found, and unknown errors clearly for both modes", async () => {
    const expiredVerify = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=expired-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {
          throw Object.assign(new Error("Expired"), {
            code: "auth/expired-action-code",
          });
        },
        verifyPasswordResetCode: async () => {},
      },
    );
    assert.equal(expiredVerify.ok, false);
    assert.equal(expiredVerify.mode, "verifyEmail");
    assert.match(expiredVerify.message, /expired/i);

    const invalidReset = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=resetPassword&oobCode=used-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {
          throw Object.assign(new Error("Invalid"), {
            code: "auth/invalid-action-code",
          });
        },
      },
    );
    assert.equal(invalidReset.ok, false);
    assert.equal(invalidReset.mode, "resetPassword");
    assert.match(invalidReset.message, /invalid or has already been used/i);

    const disabledVerify = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=disabled-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {
          throw Object.assign(new Error("Disabled"), {
            code: "auth/user-disabled",
          });
        },
        verifyPasswordResetCode: async () => {},
      },
    );
    assert.equal(disabledVerify.ok, false);
    assert.equal(disabledVerify.mode, "verifyEmail");
    assert.equal(disabledVerify.message, "This account has been disabled.");

    const missingUserReset = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=resetPassword&oobCode=missing-user-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {
          throw Object.assign(new Error("Missing user"), {
            code: "auth/user-not-found",
          });
        },
      },
    );
    assert.equal(missingUserReset.ok, false);
    assert.equal(missingUserReset.mode, "resetPassword");
    assert.equal(missingUserReset.message, "We could not find an account for this link.");

    const unknownVerifyError = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=verifyEmail&oobCode=unknown-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {
          throw new Error("Network failure");
        },
        verifyPasswordResetCode: async () => {},
      },
    );
    assert.equal(unknownVerifyError.ok, false);
    assert.equal(unknownVerifyError.mode, "verifyEmail");
    assert.equal(
      unknownVerifyError.message,
      "This Firebase email verification link is invalid or expired.",
    );
  });
});

describe("Firebase email action UI state machine and recovery transitions", () => {
  it("hides password form when mode=resetPassword has missing or invalid/expired oobCode", async () => {
    const missingCodeResult = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("?mode=resetPassword", "", "https://swepack.vercel.app"),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {},
      },
    );
    const missingState = applyInitialEmailActionResult(
      createInitialEmailActionState(),
      missingCodeResult,
    );
    const missingView = getEmailActionViewModel(missingState);
    assert.equal(missingView.screen, "error");
    assert.equal(missingView.showRequestNewResetLink, true);
    assert.equal(missingView.continueHref, "/login");

    const invalidCodeResult = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=resetPassword&oobCode=bad-code&continueUrl=https%3A%2F%2Fswepack-preview.vercel.app%2Flogin",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {
          throw Object.assign(new Error("Expired"), {
            code: "auth/expired-action-code",
          });
        },
      },
    );
    const invalidState = applyInitialEmailActionResult(
      createInitialEmailActionState(),
      invalidCodeResult,
    );
    const invalidView = getEmailActionViewModel(invalidState);
    assert.equal(invalidView.screen, "error");
    assert.equal(invalidView.showRequestNewResetLink, true);
    assert.equal(
      invalidView.continueHref,
      "https://swepack-preview.vercel.app/login",
    );
  });

  it("shows password form only after validated reset oobCode or legacy hash token", async () => {
    const initial = createInitialEmailActionState();
    assert.equal(getEmailActionViewModel(initial).screen, "loading");

    const validResetResult = await executeFirebaseEmailAction(
      parseFirebaseEmailAction(
        "?mode=resetPassword&oobCode=valid-reset-code",
        "",
        "https://swepack.vercel.app",
      ),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => "user@example.com",
      },
    );
    const validResetState = applyInitialEmailActionResult(initial, validResetResult);
    assert.equal(getEmailActionViewModel(validResetState).screen, "form");
    assert.equal(validResetState.actionCode, "valid-reset-code");

    const legacyResult = await executeFirebaseEmailAction(
      parseFirebaseEmailAction("", "#token=legacy-123", "https://swepack.vercel.app"),
      {
        applyActionCode: async () => {},
        verifyPasswordResetCode: async () => {},
      },
    );
    const legacyState = applyInitialEmailActionResult(initial, legacyResult);
    assert.equal(getEmailActionViewModel(legacyState).screen, "form");
    assert.equal(legacyState.token, "legacy-123");
  });

  it("never renders password form for mode=verifyEmail success or failure", async () => {
    const verifySuccess = applyInitialEmailActionResult(
      createInitialEmailActionState(),
      await executeFirebaseEmailAction(
        parseFirebaseEmailAction(
          "?mode=verifyEmail&oobCode=ok-code&continueUrl=%2Flogin",
          "",
          "https://swepack.vercel.app",
        ),
        {
          applyActionCode: async () => {},
          verifyPasswordResetCode: async () => {},
        },
      ),
    );
    const successView = getEmailActionViewModel(verifySuccess);
    assert.equal(successView.screen, "success");
    assert.equal(successView.continueLabel, "Continue to sign in");
    assert.equal(successView.showRequestNewResetLink, false);

    const verifyFailure = applyInitialEmailActionResult(
      createInitialEmailActionState(),
      await executeFirebaseEmailAction(
        parseFirebaseEmailAction(
          "?mode=verifyEmail&oobCode=bad-code",
          "",
          "https://swepack.vercel.app",
        ),
        {
          applyActionCode: async () => {
            throw Object.assign(new Error("Invalid"), {
              code: "auth/invalid-action-code",
            });
          },
          verifyPasswordResetCode: async () => {},
        },
      ),
    );
    const failureView = getEmailActionViewModel(verifyFailure);
    assert.equal(failureView.screen, "error");
    assert.equal(failureView.continueLabel, "Go to sign in");
    assert.equal(failureView.showRequestNewResetLink, false);
  });

  it("recovers from mismatch, weak-password, and transient API errors while locking expired submit codes", () => {
    const baseValidState = applyInitialEmailActionResult(
      createInitialEmailActionState(),
      {
        ok: true,
        mode: "resetPassword",
        actionCode: "valid-code",
        continueUrl: null,
      },
    );

    const weakState = applyPasswordResetFailure(
      baseValidState,
      Object.assign(new Error("Weak password"), { code: "auth/weak-password" }),
      false,
    );
    assert.equal(weakState.actionCode, "valid-code");
    assert.equal(getEmailActionViewModel(weakState).screen, "form");
    assert.match(weakState.error, /stronger password/i);

    const recoveredState = clearRetryableSubmitError(weakState);
    assert.equal(recoveredState.error, "");
    assert.equal(getEmailActionViewModel(recoveredState).screen, "form");

    const transientLegacyState = applyPasswordResetFailure(
      applyInitialEmailActionResult(createInitialEmailActionState(), {
        ok: true,
        mode: "legacyReset",
        token: "legacy-tok",
        continueUrl: null,
      }),
      new Error("Temporary server error"),
      true,
    );
    assert.equal(transientLegacyState.token, "legacy-tok");
    assert.equal(getEmailActionViewModel(transientLegacyState).screen, "form");
    assert.equal(clearRetryableSubmitError(transientLegacyState).error, "");

    const expiredSubmitState = applyPasswordResetFailure(
      baseValidState,
      Object.assign(new Error("Expired"), { code: "auth/expired-action-code" }),
      false,
    );
    assert.equal(expiredSubmitState.actionCode, "");
    assert.equal(getEmailActionViewModel(expiredSubmitState).screen, "error");
    assert.equal(clearRetryableSubmitError(expiredSubmitState).error, expiredSubmitState.error);
  });

  it("executes initial Firebase action only once across StrictMode double-mounts", async () => {
    const ref: Parameters<typeof runEmailActionOnce>[0] = { current: null };
    let applyCount = 0;

    const mountEffect = () =>
      runEmailActionOnce(ref, () =>
        executeFirebaseEmailAction(
          parseFirebaseEmailAction(
            "?mode=verifyEmail&oobCode=strict-code",
            "",
            "https://swepack.vercel.app",
          ),
          {
            applyActionCode: async () => {
              applyCount += 1;
            },
            verifyPasswordResetCode: async () => {},
          },
        ),
      );

    const [firstResult, secondResult] = await Promise.all([
      mountEffect(),
      mountEffect(),
    ]);

    assert.equal(applyCount, 1);
    assert.deepEqual(firstResult, secondResult);
    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.mode, "verifyEmail");
  });
});
