import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseCpuInfo, parseMemInfo } from "../src/lib/sysinfo.mjs";
import {
  ensureWrapper,
  isElfBinary,
  isWrapperScript,
  patchRemoteControlSystemdUnit,
} from "../src/core/agy-runner.mjs";

const ASUS_K53TK_CPUINFO = `
processor\t: 0
vendor_id\t: AuthenticAMD
model name\t: AMD A6-3420M APU with Radeon(tm) HD Graphics
flags\t\t: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ht syscall nx mmxext fxsr_opt pdpe1gb rdtscp lm 3dnowext 3dnow constant_tsc rep_good nopl nonstop_tsc cpuid extd_apicid aperfmperf pni monitor cx16 popcnt lahf_lm cmp_legacy svm extapic cr8_legacy abm sse4a misalignsse 3dnowprefetch osvw ibs skinit wdt hw_pstate
`;

const MODERN_CPUINFO = `
processor\t: 0
model name\t: AMD Ryzen 5 5600U
flags\t\t: fpu vme de sse sse2 ssse3 sse4_1 sse4_2 pclmulqdq aes avx avx2
`;

describe("ASUS K53TK CPU compat & wrapper runner", () => {
  let tmpRoot;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-runner-test-"));
  });

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("detects missing pclmulqdq/aes/avx on AMD A6-3420M and allows native modern CPU", () => {
    const k53 = parseCpuInfo(ASUS_K53TK_CPUINFO);
    assert.equal(k53.isLegacyAmdLlano, true);
    assert.equal(k53.needsQemuCompat, true);
    assert.deepEqual(k53.missingAgyFlags, ["pclmulqdq", "aes", "avx"]);
    assert.equal(k53.flags.svm, true);

    const mod = parseCpuInfo(MODERN_CPUINFO);
    assert.equal(mod.needsQemuCompat, false);
    assert.deepEqual(mod.missingAgyFlags, []);

    const mem = parseMemInfo("MemTotal:        3600000 kB\nMemFree:          400000 kB\nMemAvailable:    1800000 kB\nSwapTotal: 2000000 kB\nSwapFree: 1900000 kB\n");
    assert.equal(mem.totalMB, 3516);
    assert.equal(mem.availableMB, 1758);
  });

  it("wraps an ELF agy binary safely and patches Remote Control systemd unit", () => {
    const binDir = join(tmpRoot, "bin");
    mkdirSync(binDir, { recursive: true });
    const agyBin = join(binDir, "agy");
    const agyReal = join(binDir, "agy.real");
    const unitFile = join(tmpRoot, "antigravity-cli-daemon.service");
    const wrapperSrc = new URL("../bin/agy-compat-wrapper.sh", import.meta.url).pathname;

    // Zapisz naglowek ELF (\x7fELF)
    writeFileSync(agyBin, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]));
    assert.equal(isElfBinary(agyBin), true);

    writeFileSync(
      unitFile,
      `[Service]\nExecStart=${agyReal} remote-control daemon\nRestart=always\n`,
      "utf8"
    );

    const res = ensureWrapper({
      agyBinPath: agyBin,
      agyRealBinPath: agyReal,
      wrapperSourcePath: wrapperSrc,
      systemdUnitPath: unitFile,
    });

    assert.equal(res.ok, true);
    assert.equal(res.action, "wrapped_elf");
    assert.equal(res.systemdPatched, true);
    assert.equal(isElfBinary(agyReal), true);
    assert.equal(isWrapperScript(agyBin), true);

    const patchedUnit = readFileSync(unitFile, "utf8");
    assert.ok(patchedUnit.includes(`ExecStart=${agyBin} remote-control`));

    // Ponowne uruchomienie musi byc idempotentne
    const second = ensureWrapper({
      agyBinPath: agyBin,
      agyRealBinPath: agyReal,
      wrapperSourcePath: wrapperSrc,
      systemdUnitPath: unitFile,
    });
    assert.equal(second.action, "updated_wrapper");
    assert.equal(patchRemoteControlSystemdUnit(unitFile, agyBin, agyReal).patched, false);
  });
});
