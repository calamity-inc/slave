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
