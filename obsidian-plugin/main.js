/*
 * AI-agent postvak — Obsidian-plugin
 *
 * Je AI-agent-app (op je telefoon) zet elke opname als los briefje in de map
 * _postvak van de GitHub-repository jesuisbicabi/obsidian-vault.
 * Deze plugin kijkt om de paar minuten in dat postvak, zet elke opname in je
 * dagnotitie en/of maandoverzicht (precies zoals de app dat vroeger deed) en
 * haalt het briefje daarna van GitHub weg.
 *
 * Een briefje wordt eerst van GitHub verwijderd ("geclaimd") en pas daarna
 * ingevoegd. Lukt het verwijderen niet, dan heeft een ander apparaat hem al
 * gepakt en slaan we hem over. Zo komt een opname nooit dubbel in je notitie.
 * Gaat het invoegen daarna toch mis, dan bewaren we het briefje in de map
 * "_postvak-fout" in je vault, zodat er niets verloren gaat.
 */
'use strict';

var obsidian = require('obsidian');

var DEFAULT_SETTINGS = {
  githubToken: '',
  githubUser: 'jesuisbicabi',
  githubRepo: 'obsidian-vault',
  intervalMinutes: 2,
  enabled: true
};

var POSTVAK = '_postvak';
var FOUT_MAP = '_postvak-fout';

// ─── Invoeg-logica (letterlijk overgenomen uit de AI-agent-app) ─────────────

function insertCheckin(fileContent, todayHeading, dailyLink, newLines) {
  var checkinHeader = '**📋 Check-ins**';

  // Zoek de dag-sectie van vandaag
  var dayIndex = fileContent.indexOf(todayHeading);

  if (dayIndex === -1) {
    // Dag bestaat nog niet — voeg BOVENAAN toe (na eventuele frontmatter of eerste regel)
    var headingWithLink = todayHeading + ' ' + dailyLink;
    var dayBlock = headingWithLink + '\n\n' + checkinHeader + '\n' + newLines + '\n\n';

    // Zoek de eerste ## heading om vóór in te voegen
    var firstHeading = fileContent.search(/^## /m);
    if (firstHeading === -1) {
      // Geen headings — plak bovenaan
      return dayBlock + fileContent.trimStart();
    } else {
      return fileContent.slice(0, firstHeading) + dayBlock + fileContent.slice(firstHeading);
    }
  }

  // Dag bestaat al — check of de dailyLink al aanwezig is, zo niet voeg toe
  var dayLineEnd = fileContent.indexOf('\n', dayIndex);
  var dayLine = fileContent.slice(dayIndex, dayLineEnd);
  if (dayLine.indexOf('[[') === -1) {
    // Link nog niet aanwezig — voeg toe aan de heading regel
    fileContent = fileContent.slice(0, dayLineEnd) + ' ' + dailyLink + fileContent.slice(dayLineEnd);
    // Herbereken dayIndex (niet veranderd) en dayLineEnd
    dayLineEnd = fileContent.indexOf('\n', dayIndex);
  }

  // Zoek het einde van de dag-sectie (volgende ## heading of einde bestand)
  var afterDay = fileContent.indexOf('\n## ', dayIndex + todayHeading.length);
  var daySection = afterDay === -1 ? fileContent.slice(dayIndex) : fileContent.slice(dayIndex, afterDay);

  var checkinIndex = daySection.indexOf(checkinHeader);

  if (checkinIndex !== -1) {
    // Check-ins blok bestaat al — voeg regel(s) toe na het blok
    var afterCheckin = daySection.indexOf('\n###', checkinIndex);
    var afterCheckin2 = daySection.indexOf('\n---', checkinIndex);
    var insertAt;
    if (afterCheckin !== -1 && (afterCheckin2 === -1 || afterCheckin < afterCheckin2)) {
      insertAt = checkinIndex + afterCheckin;
    } else if (afterCheckin2 !== -1) {
      insertAt = checkinIndex + afterCheckin2;
    } else {
      insertAt = daySection.length;
    }

    var updatedDaySection = daySection.slice(0, insertAt) + '\n' + newLines + daySection.slice(insertAt);
    if (afterDay === -1) {
      return fileContent.slice(0, dayIndex) + updatedDaySection;
    } else {
      return fileContent.slice(0, dayIndex) + updatedDaySection + fileContent.slice(afterDay);
    }

  } else {
    // Geen check-ins blok — voeg het toe aan het einde van de dag-sectie, voor de --- of volgende ##
    var insertPos = daySection.search(/\n---\s*\n(?![\s\S]*\n---)/);
    if (insertPos === -1) insertPos = daySection.length;

    var checkinBlock = '\n\n' + checkinHeader + '\n' + newLines;
    var updatedDaySection2 = daySection.slice(0, insertPos) + checkinBlock + daySection.slice(insertPos);

    if (afterDay === -1) {
      return fileContent.slice(0, dayIndex) + updatedDaySection2;
    } else {
      return fileContent.slice(0, dayIndex) + updatedDaySection2 + fileContent.slice(afterDay);
    }
  }
}

// Voeg een 📌 Speerpunten-blok toe aan de dag-sectie van het maandoverzicht.
// Nieuwste dag bovenaan; speerpunten staan bovenaan de dag (vóór de check-ins).
function insertSpeerpunten(fileContent, todayHeading, dailyLink, newLines) {
  var header = '**📌 Speerpunten**';
  var dayIndex = fileContent.indexOf(todayHeading);

  if (dayIndex === -1) {
    // Dag bestaat nog niet — voeg BOVENAAN toe (vóór de eerste ## heading)
    var headingWithLink = todayHeading + ' ' + dailyLink;
    var dayBlock = headingWithLink + '\n\n' + header + '\n' + newLines + '\n\n';
    var firstHeading = fileContent.search(/^## /m);
    if (firstHeading === -1) {
      return dayBlock + fileContent.trimStart();
    }
    return fileContent.slice(0, firstHeading) + dayBlock + fileContent.slice(firstHeading);
  }

  // Dag bestaat al — zorg dat de dag-link op de heading-regel staat
  var dayLineEnd = fileContent.indexOf('\n', dayIndex);
  if (dayLineEnd === -1) dayLineEnd = fileContent.length;
  var dayLine = fileContent.slice(dayIndex, dayLineEnd);
  if (dayLine.indexOf('[[') === -1) {
    fileContent = fileContent.slice(0, dayLineEnd) + ' ' + dailyLink + fileContent.slice(dayLineEnd);
  }

  // Bepaal de dag-sectie (tot de volgende ## heading of einde bestand)
  var afterDay = fileContent.indexOf('\n## ', dayIndex + todayHeading.length);
  var daySection = afterDay === -1 ? fileContent.slice(dayIndex) : fileContent.slice(dayIndex, afterDay);

  var spIndex = daySection.indexOf(header);
  var updatedDaySection;
  if (spIndex !== -1) {
    // Speerpunten-blok bestaat al — voeg regels toe ná de bestaande bullets
    var afterSp = daySection.indexOf('\n\n', spIndex);
    var insertAt = afterSp === -1 ? daySection.length : afterSp;
    updatedDaySection = daySection.slice(0, insertAt) + '\n' + newLines + daySection.slice(insertAt);
  } else {
    // Geen speerpunten-blok — voeg toe direct na de heading-regel (bovenaan de dag)
    var hdrEnd = daySection.indexOf('\n');
    if (hdrEnd === -1) hdrEnd = daySection.length;
    updatedDaySection = daySection.slice(0, hdrEnd) + '\n\n' + header + '\n' + newLines + daySection.slice(hdrEnd);
  }

  if (afterDay === -1) {
    return fileContent.slice(0, dayIndex) + updatedDaySection;
  }
  return fileContent.slice(0, dayIndex) + updatedDaySection + fileContent.slice(afterDay);
}


// Dagnotitie: nieuw bestand = maandlink + notitie; bestaat hij al, dan komt de
// opname eronder met een streep en de tijd (titel weggelaten).
function mergeDailyNote(existingContent, item) {
  if (existingContent === null) {
    return item.vitalityLink + '\n\n' + item.noteContent;
  }
  var bodyContent = item.noteContent.replace(/^#\s+[^\n]+\n/, '').trimStart();
  return existingContent.trimEnd() + '\n\n---\n\n🕐 ' + item.timeStr + '\n\n' + bodyContent;
}

// ─── Hulpjes ────────────────────────────────────────────────────────────────

function b64ToUtf8(b64) {
  var bin = atob(String(b64).replace(/\s/g, ''));
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

// ─── Plugin ─────────────────────────────────────────────────────────────────

class AiAgentPostvakPlugin extends obsidian.Plugin {

  async onload() {
    this.busy = false;
    this.timer = null;
    await this.loadSettings();
    this.addSettingTab(new PostvakSettingTab(this.app, this));

    this.addCommand({
      id: 'postvak-nu-ophalen',
      name: 'Postvak nu ophalen',
      callback: () => this.checkPostvak(true)
    });

    // Even wachten tot Obsidian (en Syncthing) klaar is met opstarten
    this.app.workspace.onLayoutReady(() => {
      window.setTimeout(() => this.checkPostvak(false), 5000);
      this.restartTimer();
    });
  }

  onunload() {
    if (this.timer) window.clearInterval(this.timer);
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.restartTimer();
  }

  restartTimer() {
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    var min = Math.max(1, Number(this.settings.intervalMinutes) || 2);
    this.timer = window.setInterval(() => this.checkPostvak(false), min * 60 * 1000);
    this.registerInterval(this.timer);
  }

  apiUrl(path) {
    return 'https://api.github.com/repos/' + this.settings.githubUser + '/' + this.settings.githubRepo + '/contents/' + encodePath(path);
  }

  async gh(method, path, body) {
    var opts = {
      url: this.apiUrl(path),
      method: method,
      headers: {
        Authorization: 'token ' + this.settings.githubToken,
        Accept: 'application/vnd.github+json'
      },
      throw: false
    };
    if (body) {
      opts.contentType = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return obsidian.requestUrl(opts);
  }

  // Pad uit de app ("InMyMind/01 - ...") omzetten naar een pad in deze vault.
  // Is de vault de hele "Obsidian Vault"-map, dan blijft InMyMind/ staan;
  // is de vault InMyMind zelf, dan halen we dat stukje eraf.
  vaultPath(p) {
    var first = p.split('/')[0];
    var top = this.app.vault.getAbstractFileByPath(first);
    if (top && top instanceof obsidian.TFolder) return obsidian.normalizePath(p);
    if (first === 'InMyMind') return obsidian.normalizePath(p.slice('InMyMind/'.length));
    return obsidian.normalizePath(p);
  }

  async ensureFolder(folderPath) {
    if (!folderPath) return;
    var parts = folderPath.split('/');
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur = cur ? cur + '/' + parts[i] : parts[i];
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        try { await this.app.vault.createFolder(cur); } catch (e) { /* bestaat al */ }
      }
    }
  }

  // Lees-pas-aan-schrijf op één bestand. fn(oudeInhoudOfNull) => nieuweInhoud
  async updateFile(path, fn) {
    var file = this.app.vault.getAbstractFileByPath(path);
    if (file && file instanceof obsidian.TFile) {
      await this.app.vault.process(file, (data) => fn(data));
    } else {
      await this.ensureFolder(path.split('/').slice(0, -1).join('/'));
      await this.app.vault.create(path, fn(null));
    }
  }

  async applyItem(item) {
    if (item.kind === 'note') {
      await this.updateFile(this.vaultPath(item.dailyPath), (old) => mergeDailyNote(old, item));
      if (item.speerLines) {
        await this.updateFile(this.vaultPath(item.monthPath),
          (old) => insertSpeerpunten(old || '', item.monthHeading, item.monthLink, item.speerLines));
      }
    } else if (item.kind === 'checkin') {
      await this.updateFile(this.vaultPath(item.monthPath),
        (old) => insertCheckin(old || '', item.todayHeading, item.dailyLink, item.newLines));
    } else {
      throw new Error('Onbekend soort briefje: ' + item.kind);
    }
  }

  async saveFailed(name, raw, err) {
    try {
      await this.ensureFolder(FOUT_MAP);
      var path = obsidian.normalizePath(FOUT_MAP + '/' + name);
      if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.create(path, raw);
    } catch (e) { console.error('[AI-agent postvak] kon fout-briefje niet bewaren', e); }
    new obsidian.Notice('⚠️ AI-agent: een opname kon niet worden ingevoegd. Hij staat veilig in de map ' + FOUT_MAP + '.\n' + (err && err.message ? err.message : ''), 15000);
  }

  async checkPostvak(manual) {
    if (this.busy) return;
    if (!this.settings.enabled && !manual) return;
    if (!this.settings.githubToken) {
      if (manual) new obsidian.Notice('AI-agent postvak: vul eerst je GitHub-token in bij de instellingen.');
      return;
    }
    this.busy = true;
    var done = 0;
    try {
      var list = await this.gh('GET', POSTVAK);
      if (list.status === 404) {
        if (manual) new obsidian.Notice('📭 AI-agent: postvak is leeg.');
        return;
      }
      if (list.status !== 200) throw new Error('GitHub gaf status ' + list.status + ' bij het openen van het postvak');
      var files = (list.json || [])
        .filter((f) => f.type === 'file' && f.name.endsWith('.json'))
        .sort((a, b) => a.name.localeCompare(b.name));

      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var res = await this.gh('GET', POSTVAK + '/' + f.name);
        if (res.status !== 200) continue; // al door een ander apparaat gepakt
        var raw = b64ToUtf8(res.json.content);

        // Claimen: verwijderen met de juiste sha. Mislukt dat, dan was een ander apparaat sneller.
        var del = await this.gh('DELETE', POSTVAK + '/' + f.name, {
          message: 'Postvak opgehaald: ' + f.name,
          sha: res.json.sha
        });
        if (del.status !== 200) continue;

        try {
          await this.applyItem(JSON.parse(raw));
          done++;
        } catch (e) {
          console.error('[AI-agent postvak]', e);
          await this.saveFailed(f.name, raw, e);
        }
      }
      if (done > 0) {
        new obsidian.Notice('📥 AI-agent: ' + done + (done === 1 ? ' opname' : ' opnames') + ' toegevoegd aan je vault.');
      } else if (manual) {
        new obsidian.Notice('📭 AI-agent: postvak is leeg.');
      }
    } catch (e) {
      console.error('[AI-agent postvak]', e);
      if (manual) new obsidian.Notice('⚠️ AI-agent postvak: ' + e.message, 10000);
    } finally {
      this.busy = false;
    }
  }
}

class PostvakSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    var el = this.containerEl;
    el.empty();
    el.createEl('p', { text: 'Haalt de opnames van je AI-agent-app op uit het postvak op GitHub en zet ze in je dagnotitie en maandoverzicht.' });

    new obsidian.Setting(el)
      .setName('GitHub-token')
      .setDesc('Een token met lees- en schrijfrechten (Contents) op de repository hieronder.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('github_pat_...')
          .setValue(this.plugin.settings.githubToken)
          .onChange(async (v) => { this.plugin.settings.githubToken = v.trim(); await this.plugin.saveSettings(); });
      });

    new obsidian.Setting(el)
      .setName('GitHub-gebruikersnaam')
      .addText((t) => t.setValue(this.plugin.settings.githubUser)
        .onChange(async (v) => { this.plugin.settings.githubUser = v.trim(); await this.plugin.saveSettings(); }));

    new obsidian.Setting(el)
      .setName('Repository')
      .addText((t) => t.setValue(this.plugin.settings.githubRepo)
        .onChange(async (v) => { this.plugin.settings.githubRepo = v.trim(); await this.plugin.saveSettings(); }));

    new obsidian.Setting(el)
      .setName('Elke hoeveel minuten kijken')
      .addText((t) => t.setValue(String(this.plugin.settings.intervalMinutes))
        .onChange(async (v) => { this.plugin.settings.intervalMinutes = Math.max(1, parseInt(v, 10) || 2); await this.plugin.saveSettings(); }));

    new obsidian.Setting(el)
      .setName('Automatisch ophalen')
      .addToggle((t) => t.setValue(this.plugin.settings.enabled)
        .onChange(async (v) => { this.plugin.settings.enabled = v; await this.plugin.saveSettings(); }));

    new obsidian.Setting(el)
      .setName('Nu ophalen')
      .addButton((b) => b.setButtonText('📥 Postvak nu ophalen').onClick(() => this.plugin.checkPostvak(true)));
  }
}

module.exports = AiAgentPostvakPlugin;
