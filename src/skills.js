import fs from "node:fs";
import path from "node:path";
import { configDir } from "./paths.js";

const unquote = (value) => {
	const first = value[0];
	if ((first === "\"" || first === "'") && value.at(-1) === first && value.length >= 2) {
		return value.slice(1, -1);
	}
	return value;
};

const parseFrontmatter = (text) => {
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
	if (!match) {
		return {};
	}

	const fields = {};
	let currentKey = null;
	for (const line of match[1].split(/\r?\n/)) {
		const keyValue = /^([\w-]+):\s*(.*)$/.exec(line);
		if (keyValue) {
			currentKey = keyValue[1];
			const raw = keyValue[2].trim();
			// Block scalars (| or >) are folded into a single line below.
			fields[currentKey] = /^[>|][+-]?$/.test(raw) ? "" : unquote(raw);
		}
		else if (currentKey && /^\s+\S/.test(line)) {
			// Indented continuation line of a multi-line value.
			fields[currentKey] = `${fields[currentKey]} ${line.trim()}`.trim();
		}
	}
	return fields;
};

const enumerateSkills = (skillsDir) => {
	const skills = Object.create(null);
	for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			const skillPath = path.join(skillsDir, entry.name);
			const skillFile = path.join(skillPath, "SKILL.md");
			if (!fs.existsSync(skillFile)) {
				console.log(`Invalid skill (missing SKILL.md): ${skillPath}`);
				continue;
			}
			const frontmatter = parseFrontmatter(fs.readFileSync(skillFile, "utf8"));
			if (!frontmatter.description) {
				console.log(`Invalid skill (missing description): ${skillPath}`);
				continue;
			}
			skills[frontmatter.name || entry.name] = {
				path: skillPath,
				description: frontmatter.description,
			};
		}
	}
	return skills;
};

export const skillsDir = path.join(configDir, "skills");
export const disabledSkillsDir = path.join(configDir, "skills-disabled");

fs.mkdirSync(skillsDir, { recursive: true });
fs.mkdirSync(disabledSkillsDir, { recursive: true });

export const skills = enumerateSkills(skillsDir);
export const getDisabledSkills = () => enumerateSkills(disabledSkillsDir);

export const setSkillEnabled = (name, enable) => {
	const fromDir = enable ? disabledSkillsDir : skillsDir;
	const toDir = enable ? skillsDir : disabledSkillsDir;
	const skill = enumerateSkills(fromDir)[name];
	if (!skill) {
		const state = enable ? "enabled" : "disabled";
		if (enumerateSkills(toDir)[name]) {
			throw new Error(`Skill ${name} is already ${state}.`);
		}
		throw new Error(`No such ${enable ? "disabled" : "enabled"} skill: ${name}`);
	}
	const dest = path.join(toDir, path.basename(skill.path));
	if (fs.existsSync(dest)) {
		throw new Error(`Cannot ${enable ? "enable" : "disable"} ${name}: ${dest} already exists.`);
	}
	fs.renameSync(skill.path, dest);
};

// Converts the URL into the GitHub contents API endpoint of the skill's folder.
// e.g. https://api.github.com/repos/owner/repo/contents/dir?ref=main
const parseGitHubSkillUrl = (url) => {
	const match = /^https:\/\/github\.com\/(?<owner>[^\/]+)\/(?<repo>[^\/]+)\/blob\/(?<ref>[^\/]+)(?:\/(?<subdir>[^\/]+))?\/SKILL\.md$/.exec(url.trim());
	if (!match) {
		throw new Error("Expected a GitHub URL to a SKILL.md file, e.g. https://github.com/owner/repo/blob/main/SKILL.md");
	}
	const { owner, repo, ref } = match.groups;
	const subdir = match.groups.subdir || "";
	const contentsPath = subdir ? `/${encodeURIComponent(subdir)}` : "";
	return {
		dirName: subdir || repo,
		apiUrl: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${contentsPath}?ref=${encodeURIComponent(ref)}`,
	};
};

const githubFetch = async (url) => {
	const res = await fetch(url, { headers: { "Accept": "application/vnd.github+json", "User-Agent": "slave --download-skill (+https://github.com/calamity-inc/slave)" } });
	if (!res.ok) {
		throw new Error(`GitHub request failed (${res.status} ${res.statusText}): ${url}`);
	}
	return res;
};

const isSafeName = (name) => !!name && name != "." && name != ".." && !/[\\/]/.test(name);

// Recursively collects every file below a contents API listing, with paths relative to the listed folder.
const listGitHubFiles = async (apiUrl, relPrefix, files) => {
	const entries = await (await githubFetch(apiUrl)).json();
	if (!Array.isArray(entries)) {
		throw new Error(`Expected a directory listing from ${apiUrl}`);
	}
	for (const entry of entries) {
		if (!isSafeName(entry.name)) {
			throw new Error(`Refusing to download unsafe path: ${entry.path}`);
		}
		const rel = relPrefix + entry.name;
		if (entry.type == "file") {
			if (!entry.download_url) {
				throw new Error(`No download URL for ${entry.path}`);
			}
			files.push({ rel, url: entry.download_url });
		}
		else if (entry.type == "dir") {
			await listGitHubFiles(entry.url, `${rel}/`, files);
		}
		else {
			console.log(`Skipping ${entry.path} (${entry.type})`);
		}
	}
	return files;
};

// Downloads a skill from a GitHub SKILL.md URL. If enable is true it is installed enabled, otherwise disabled.
// Returns the skill's name.
export const downloadSkill = async (url, enable) => {
	const { dirName, apiUrl } = parseGitHubSkillUrl(url);
	if (!isSafeName(dirName)) {
		throw new Error(`Invalid skill folder name: ${dirName}`);
	}
	for (const dir of [skillsDir, disabledSkillsDir]) {
		if (fs.existsSync(path.join(dir, dirName))) {
			throw new Error(`Cannot download ${dirName}: ${path.join(dir, dirName)} already exists.`);
		}
	}

	const files = await listGitHubFiles(apiUrl, "", []);

	// Stage everything first so a failed download never leaves a partial skill behind.
	const staging = fs.mkdtempSync(path.join(configDir, "skill-download-"));
	try {
		for (const file of files) {
			const res = await githubFetch(file.url);
			const filePath = path.join(staging, file.rel);
			fs.mkdirSync(path.dirname(filePath), { recursive: true });
			fs.writeFileSync(filePath, Buffer.from(await res.arrayBuffer()));
		}

		const skillFile = path.join(staging, "SKILL.md");
		if (!fs.existsSync(skillFile)) {
			throw new Error(`No SKILL.md found at ${url}`);
		}
		const frontmatter = parseFrontmatter(fs.readFileSync(skillFile, "utf8"));
		if (!frontmatter.description) {
			throw new Error(`Invalid skill (missing description): ${url}`);
		}
		const name = frontmatter.name || dirName;
		for (const dir of [skillsDir, disabledSkillsDir]) {
			if (enumerateSkills(dir)[name]) {
				throw new Error(`A skill named ${name} already exists.`);
			}
		}

		fs.renameSync(staging, path.join(enable ? skillsDir : disabledSkillsDir, dirName));
		return name;
	}
	finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
};
