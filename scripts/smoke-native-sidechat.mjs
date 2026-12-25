import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const FIRST = 'SIDECHAT HANDOFF SOURCE FIRST 2026';
const SECOND = 'SIDECHAT HANDOFF SOURCE SECOND 2026';
const TOOL_DIR = path.resolve('../.pagedock-tools');

async function main() {
  const executable = process.argv[2] && path.resolve(process.argv[2]);
  assert(executable, 'Pass the packaged PageDock Native Preview executable as the first argument.');
  await fs.access(executable);
  await fs.mkdir(TOOL_DIR, { recursive: true });

  const qa = await fs.mkdtemp(path.join(TOOL_DIR, 'native-sidechat-smoke-'));
  const library = path.join(qa, 'Library');
  const profile = path.join(qa, 'Profile');
  const roaming = path.join(profile, 'Roaming');
  const local = path.join(profile, 'Local');
  const config = path.join(profile, 'Config');
  const documents = path.join(profile, 'Documents');
  const codexHome = path.join(profile, 'Codex');
  const webviewProfile = path.join(profile, 'WebView2');
  await Promise.all([library, roaming, local, config, documents, codexHome, webviewProfile]
    .map((directory) => fs.mkdir(directory, { recursive: true })));

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage();
  page.drawText(FIRST, { font, x: 72, y: 715, size: 19 });
  page.drawText(SECOND, { font, x: 72, y: 665, size: 19 });
  await fs.writeFile(path.join(library, 'SideChat smoke.pdf'), await pdf.save());

  const instanceToken = randomBytes(24).toString('hex');
  const browser = spawn(executable, [
    '--native-ui-smoke-test',
    `--pagedock-isolated-smoke-instance=${instanceToken}`,
  ], {
    cwd: path.dirname(executable),
    env: {
      ...process.env,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      USERPROFILE: profile,
      PAGEDOCK_ROOT: library,
      PAGEDOCK_CONFIG_DIR: config,
      PAGEDOCK_ISOLATED_SMOKE_TOKEN: instanceToken,
      CODEX_HOME: codexHome,
      WEBVIEW2_USER_DATA_FOLDER: webviewProfile,
    },
    windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  browser.stdout.on('data', (chunk) => { log = (log + chunk).slice(-12000); });
  browser.stderr.on('data', (chunk) => { log = (log + chunk).slice(-12000); });

  try {
    const exit = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        browser.kill();
        reject(new Error(`Native WebView2 UI smoke timed out after 90 seconds.\n${log}`));
      }, 90000);
      browser.once('error', (error) => { clearTimeout(timeout); reject(error); });
      browser.once('close', (code, signal) => {
        clearTimeout(timeout);
        resolve({ code, signal });
      });
    });
    const reportPath = path.join(library, 'smoke-status.json');
    const reportText = await fs.readFile(reportPath, 'utf8').catch(() => '');
    assert.equal(exit.code, 0, `Native WebView2 smoke exited ${exit.code ?? exit.signal}.\n${reportText}\n${log}`);
    const report = JSON.parse(reportText);
    assert.equal(report.topbarOpened, true, 'Topbar button did not open SideChat.');
    assert.equal(report.topbarReceivedSource, false, 'Topbar open unexpectedly received a source.');
    assert.equal(report.popupReadyCount, 1, 'Expected one loaded/reused SideChat window.');
    assert.equal(report.aiTurnSent, false, 'Smoke must not send an AI turn.');
    assert.equal(report.pdfSelectionHandoffs?.length, 2, 'Expected two selected-PDF handoffs.');
    const [first, second] = report.pdfSelectionHandoffs;
    for (const [source, expected] of [[first, FIRST], [second, SECOND]]) {
      assert.equal(source.scope, 'selection');
      assert.equal(source.text.trim(), expected);
      assert.equal(source.page, 1);
      assert(source.documentId, 'Handoff omitted PDF document identity.');
      assert(source.rectCount > 0, 'Handoff omitted the selected region.');
      assert(source.pdfPath.endsWith('SideChat smoke.pdf'), 'Handoff path was not the synthetic PDF.');
    }
    assert.equal(second.documentId, first.documentId, 'Repeated handoff changed PDF identity.');
    assert.equal(second.pdfPath, first.pdfPath, 'Repeated handoff changed PDF path.');
    assert.equal(report.questionActionAttachedText, FIRST, '질문하기 did not attach the selected synthetic text.');
    assert.equal(report.questionDraftEmpty, true, '질문하기 unexpectedly inserted draft text.');
    assert.equal(report.questionAiTurnSent, false, '질문하기 unexpectedly sent an AI turn.');
    assert.equal(report.popupOpened, true, '창으로 질문 did not open the PDF chat popup.');
    assert.equal(report.popupAttachedText, FIRST, 'PDF chat popup did not receive the exact selected synthetic text.');
    assert(report.popupSessionId, 'PDF chat popup omitted session identity.');
    assert(report.popupDocumentId, 'PDF chat popup omitted PDF identity.');
    assert.equal(report.returnedToReader, true, 'PDF chat popup did not return composer ownership to Reader.');
    assert.equal(report.returnedSourceText, SECOND, 'PDF chat return did not restore the returned synthetic selection.');
    assert.equal(report.aiTurnSent, false, 'PDF selection flow sent an AI turn.');
    console.log('Native WebView2 PASS: SideChat source handoffs, Reader 질문하기 attachment, selected-source PDF popup transfer, and return to Reader all passed. No AI turn was sent.');
    console.log(`Isolated synthetic QA data and report: ${qa}`);
  } catch (error) {
    await fs.writeFile(path.join(qa, 'native-sidechat-smoke.log'), `${error.stack || error}\n\n${log}`);
    throw error;
  } finally {
    if (browser.exitCode === null && browser.signalCode === null) browser.kill();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
