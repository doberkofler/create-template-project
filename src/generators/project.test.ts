import {describe, it, expect, vi, beforeEach} from 'vitest';
import {generateProject} from './project.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execa} from 'execa';
import * as p from '@clack/prompts';
import {z} from 'zod';
import {getBaseTemplate} from '#templates/base/index.js';
import {isSeedFile} from '#shared/file.js';
import {type ProjectOptions, type TemplateDefinition} from '#shared/types.js';

const pathExists = async (filePath: string): Promise<boolean> => {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
};

const createProjectOptions = (overrides: Partial<ProjectOptions> & Pick<ProjectOptions, 'template' | 'projectName' | 'directory'>): ProjectOptions => ({
	author: 'Test Author',
	githubUsername: 'test-user',
	packageManager: 'npm',
	createGithubRepository: false,
	update: false,
	build: false,
	progress: true,
	...overrides,
});

const createExitCodeError = (message: string, exitCode: number): Error & {exitCode: number} => Object.assign(new Error(message), {exitCode});

const getNextMajorVersion = (version: string): string => {
	const match = /^(?<major>\d+)\./u.exec(version);
	if (match?.groups?.major === undefined) {
		throw new Error(`Expected an exact semantic version, received "${version}".`);
	}
	return `${Number(match.groups.major) + 1}.0.0`;
};

const templateDefinitionFactory = (overrides: Partial<TemplateDefinition>): TemplateDefinition => ({
	name: 'base',
	description: 'base template',
	components: [],
	dependencies: {},
	devDependencies: {},
	files: [],
	scripts: {},
	...overrides,
});

const packageJsonSchema = z
	.object({
		name: z.string().optional(),
		author: z.string().optional(),
		bin: z.string().optional(),
		private: z.boolean().optional(),
		files: z.array(z.string()).optional(),
		main: z.string().optional(),
		module: z.string().optional(),
		types: z.string().optional(),
		version: z.string().optional(),
		packageManager: z.string().optional(),
		scripts: z.record(z.string(), z.string()).default({}),
		dependencies: z.record(z.string(), z.unknown()).default({}),
		devDependencies: z.record(z.string(), z.unknown()).default({}),
		peerDependencies: z.record(z.string(), z.unknown()).default({}),
		workspaces: z.array(z.string()).optional(),
	})
	.loose();

const readPackageJson = async (projectPath: string): Promise<z.infer<typeof packageJsonSchema>> => {
	const raw = await fs.readFile(path.join(projectPath, 'package.json'), 'utf8');
	const parsed = JSON.parse(raw) as unknown;
	return packageJsonSchema.parse(parsed);
};

const setExecaMock = (implementation: (cmd: string, args?: string[]) => {stdout: string; stderr: string} | Promise<{stdout: string; stderr: string}>): void => {
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
	vi.mocked(execa).mockImplementation(implementation as unknown as typeof execa);
};

const spinnerMock: ReturnType<typeof p.spinner> = {
	start: vi.fn<(message?: string) => void>(),
	stop: vi.fn<(message?: string, code?: number) => void>(),
	message: vi.fn<(message: string) => void>(),
	cancel: vi.fn<(message?: string) => void>(),
	error: vi.fn<(message?: string) => void>(),
	clear: vi.fn<() => void>(),
	isCancelled: false,
};

vi.mock(import('execa'));
vi.mock(import('@clack/prompts'), async (importOriginal) => {
	const {createPromptsMock} = await import('./test-mocks.js');
	return createPromptsMock(importOriginal);
});

vi.mock(import('#templates/base/index.js'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		getBaseTemplate: vi.fn<(opts: ProjectOptions) => TemplateDefinition>(actual.getBaseTemplate),
	};
});

describe('generateProject', () => {
	const tmpDir = path.join(os.tmpdir(), `create-template-project-test-${Math.random().toString(36).slice(2)}`);

	beforeEach(async () => {
		vi.clearAllMocks();
		const actual = await vi.importActual<{getBaseTemplate: (opts: ProjectOptions) => TemplateDefinition}>('#templates/base/index.js');
		vi.mocked(getBaseTemplate).mockImplementation(actual.getBaseTemplate);
		vi.mocked(p.spinner).mockReturnValue(spinnerMock);
		setExecaMock(() => ({stdout: '', stderr: ''}));
		await fs.mkdir(tmpDir, {recursive: true});
	});

	it('should scaffold a cli project correctly', async () => {
		const projectName = 'test-cli-project';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			author: 'Test Author',
			createGithubRepository: true,
			directory: projectPath,
			update: false,
			build: true,
		});
		await generateProject(opts);
		await expect(pathExists(projectPath)).resolves.toBe(true);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.name).toBe(projectName);
		expect(pkg.author).toBe('Test Author');
		expect(pkg).toMatchObject({private: false});
		expect(pkg.bin).toBe('./dist/index.js');
		expect(pkg.dependencies).toHaveProperty('commander');
		expect(pkg.devDependencies).toHaveProperty('conventional-changelog');
		expect(pkg.devDependencies).toHaveProperty('conventional-changelog-angular');
		expect(pkg.scripts['create-changelog']).toBe('conventional-changelog -p angular -i CHANGELOG.md -s -r 0');
		expect(pkg.scripts.verify).toContain('npm run integration-test');
		expect(pkg.scripts.ci).toBeUndefined();
		expect(pkg.scripts['integration-test']).toBe('node -e ""');

		// Verify index.ts has hashbang
		const indexContent = await fs.readFile(path.join(projectPath, 'src/index.ts'), 'utf8');
		expect(indexContent).toContain('#!/usr/bin/env node');

		// Verify oxc.config.ts exists
		await expect(pathExists(path.join(projectPath, 'oxc.config.ts'))).resolves.toBe(true);
		const cliOxcConfig = await fs.readFile(path.join(projectPath, 'oxc.config.ts'), 'utf8');
		expect(cliOxcConfig).toContain('node: true');

		// Verify README.md contains project name
		const readme = await fs.readFile(path.join(projectPath, 'README.md'), 'utf8');
		expect(readme).toContain(projectName);

		// Verify LICENSE exists and contains author/year
		await expect(pathExists(path.join(projectPath, 'LICENSE'))).resolves.toBe(true);
		const license = await fs.readFile(path.join(projectPath, 'LICENSE'), 'utf8');
		expect(license).toContain('Test Author');
		expect(license).toContain(new Date().getFullYear().toString());

		// Verify Husky hooks exist and are executable (simulated by checking if chmod was called or just if file exists in test)
		await expect(pathExists(path.join(projectPath, '.husky/pre-commit'))).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, '.husky/commit-msg'))).resolves.toBe(true);

		const preCommit = await fs.readFile(path.join(projectPath, '.husky/pre-commit'), 'utf8');
		expect(preCommit).toContain('npm run verify');
		const releaseConfig = await fs.readFile(path.join(projectPath, '.release-it.json'), 'utf8');
		expect(releaseConfig).toContain('"before:init": "npm run verify"');
		const updateWorkflow = await fs.readFile(path.join(projectPath, '.github/workflows/update-dependencies.yml'), 'utf8');
		expect(updateWorkflow).toContain('run: npm run verify');

		expect(execa).toHaveBeenCalledWith('git', ['init', '--initial-branch=main'], expect.anything());
		expect(execa).toHaveBeenCalledWith('git', ['add', '.'], expect.anything());
		expect(execa).toHaveBeenCalledWith('git', ['commit', '-m', 'chore: initial scaffold'], expect.anything());
		expect(execa).toHaveBeenCalledWith('gh', ['repo', 'create', projectName, '--public', '--source=.', '--remote=origin', '--push'], expect.anything());
		expect(execa).toHaveBeenCalledWith('npm', ['install'], expect.anything());
		expect(execa).toHaveBeenCalledWith('npm', ['run', 'verify'], expect.anything());
	});

	it('should handle git init failure', async () => {
		const projectName = 'test-git-fail';
		const projectPath = path.join(tmpDir, projectName);
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'init') {
				throw new Error('git fail');
			}
			return {stdout: '', stderr: ''};
		});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining('git fail'));
	});

	it('should scaffold a web-vanilla project correctly', async () => {
		const projectName = 'test-web-vanilla-project';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-vanilla',
			projectName,
			createGithubRepository: false,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		await expect(pathExists(projectPath)).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'index.html'))).resolves.toBe(true);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.scripts.verify).toContain('npm run integration-test');
		expect(pkg.scripts['integration-test']).toBe('playwright test');
	});

	it('should scaffold a web-widget project correctly', async () => {
		const projectName = 'test-web-widget-project';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-widget',
			projectName,
			createGithubRepository: false,
			directory: projectPath,
			update: false,
		});

		await generateProject(opts);

		await expect(pathExists(projectPath)).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'src/lib/widget.ts'))).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'src/styles/index.css'))).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'tsdown.config.ts'))).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'typedoc.json'))).resolves.toBe(true);

		const pkg = await readPackageJson(projectPath);
		expect(pkg).toHaveProperty('private', false);
		expect(pkg.files).toContain('dist');
		expect(pkg.main).toBe('./dist/index.mjs');
		expect(pkg.types).toBe('./dist/index.d.mts');
		expect(pkg.devDependencies).toHaveProperty('tsdown');
		expect(pkg.devDependencies).toHaveProperty('typedoc');
		expect(pkg.devDependencies).toHaveProperty('stylelint');
		expect(pkg.peerDependencies).toHaveProperty('react');
		expect(pkg.scripts.verify).toContain('run build:lib');
		expect(pkg.scripts.verify).toContain('run docs:api');
		expect(pkg.scripts.verify).toContain('npm run integration-test');
		expect(pkg.scripts['integration-test']).toBe('playwright test');
	});

	it('should scaffold a web-app project correctly', async () => {
		const projectName = 'test-web-app-project';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-app',
			projectName,
			createGithubRepository: false,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		await expect(pathExists(projectPath)).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'src/index.tsx'))).resolves.toBe(true);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.scripts.verify).toContain('npm run integration-test');
		expect(pkg.scripts['integration-test']).toBe('playwright test');
		const webAppOxcConfig = await fs.readFile(path.join(projectPath, 'oxc.config.ts'), 'utf8');
		expect(webAppOxcConfig).not.toContain('node: true');
	});

	it('should scaffold a web-fullstack project correctly', async () => {
		const projectName = 'test-web-fullstack-project';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-fullstack',
			projectName,
			createGithubRepository: false,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		await expect(pathExists(projectPath)).resolves.toBe(true);
		await expect(pathExists(path.join(projectPath, 'client/vite.config.ts'))).resolves.toBe(true);

		// Verify package.json content
		const pkg = await readPackageJson(projectPath);
		expect(pkg.dependencies).toHaveProperty('@mui/icons-material');
		expect(pkg.dependencies).toHaveProperty('@trpc/tanstack-react-query');
		expect(pkg.dependencies).not.toHaveProperty('@trpc/react-query');
		expect(pkg.devDependencies).toHaveProperty('conventional-changelog');
		expect(pkg.devDependencies).toHaveProperty('conventional-changelog-angular');
		expect(pkg.workspaces).toContain('client');
		expect(pkg.workspaces).toContain('server');
		expect(pkg.scripts['create-changelog']).toBe('conventional-changelog -p angular -i CHANGELOG.md -s -r 0');
		expect(pkg.scripts.verify).toContain('npm run integration-test');
		expect(pkg.scripts['integration-test']).toBe('playwright test');

		const fullstackOxcConfig = await fs.readFile(path.join(projectPath, 'oxc.config.ts'), 'utf8');
		expect(fullstackOxcConfig).toContain('node: true');

		// Verify tsconfig.json content
		const tsconfig = await fs.readFile(path.join(projectPath, 'tsconfig.json'), 'utf8');
		expect(tsconfig).toContain('"lib": ["ES2023", "DOM", "DOM.Iterable"]');
		expect(tsconfig).toContain('"jsx": "react-jsx"');
		expect(tsconfig).toContain('"include": ["client/src/**/*", "server/src/**/*", "scripts/**/*"]');

		// Verify CONTRIBUTING.md contains dependencies
		const contributing = await fs.readFile(path.join(projectPath, 'CONTRIBUTING.md'), 'utf8');
		expect(contributing).toContain('## Dependencies');
		expect(contributing).toContain('express');
	});

	it('should warn and use empty version if dependency is missing in config', async () => {
		const projectName = 'test-missing-dep';
		const projectPath = path.join(tmpDir, projectName);
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {'missing-dep': ''},
				devDependencies: {},
				scripts: {},
				files: [],
				templateDir: undefined,
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('Dependency "missing-dep" not found'));
		const pkg = await readPackageJson(projectPath);
		expect(pkg.dependencies).toHaveProperty('missing-dep', '');
	});

	it('should handle pnpm workspaces correctly', async () => {
		const projectName = 'test-pnpm-workspaces';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-fullstack',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);

		// Verify package.json does NOT have workspaces
		const pkg = await readPackageJson(projectPath);
		expect(pkg.workspaces).toBeUndefined();
		expect(pkg.packageManager).toBeUndefined();

		// Verify pnpm-workspace.yaml exists
		const workspaceYaml = await fs.readFile(path.join(projectPath, 'pnpm-workspace.yaml'), 'utf8');
		expect(workspaceYaml).toContain('minimumReleaseAge: 1440');
		expect(workspaceYaml).toContain("- 'client'");
		expect(workspaceYaml).toContain("- 'server'");

		// Verify Husky pre-commit uses pnpm
		const preCommit = await fs.readFile(path.join(projectPath, '.husky/pre-commit'), 'utf8');
		expect(preCommit).toContain('pnpm run verify');

		// Verify scripts are updated
		expect(pkg.scripts.build).toBe('pnpm -r run build');
		expect(pkg.scripts.dev).toBe('pnpm -r run dev');
	});

	it('should use pnpm in generated Playwright server commands', async () => {
		const cases = [
			{template: 'web-vanilla', commands: ["command: 'pnpm run dev'"]},
			{template: 'web-app', commands: ["command: 'pnpm run build && pnpm run start'"]},
			{
				template: 'web-fullstack',
				commands: ["command: 'pnpm run build && node dist/index.js'", "cwd: './server'", "command: 'pnpm run dev'", "cwd: './client'"],
			},
		] as const;

		await Promise.all(
			cases.map(async ({template, commands}) => {
				const projectPath = path.join(tmpDir, `test-pnpm-playwright-${template}`);
				await generateProject(
					createProjectOptions({
						template,
						projectName: `test-${template}`,
						packageManager: 'pnpm',
						directory: projectPath,
					}),
				);

				const playwrightConfig = await fs.readFile(path.join(projectPath, 'playwright.config.ts'), 'utf8');
				for (const command of commands) {
					expect(playwrightConfig).toContain(command);
				}
				expect(playwrightConfig).not.toContain("command: 'npm ");
				expect(playwrightConfig).not.toContain('{{packageManager}}');
			}),
		);
	});

	it('should create .npmrc for pnpm projects', async () => {
		const projectName = 'test-pnpm-npmrc';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: false,
		});

		await generateProject(opts);

		const pkg = await readPackageJson(projectPath);
		expect(pkg.packageManager).toBeUndefined();
		await expect(fs.readFile(path.join(projectPath, '.npmrc'), 'utf8')).resolves.toBe('resolution-mode=highest\nnode-linker=hoisted\n');
		await expect(fs.readFile(path.join(projectPath, 'pnpm-workspace.yaml'), 'utf8')).resolves.toBe('minimumReleaseAge: 1440\n');
	});

	it('should remove an existing pnpm package manager pin on update', async () => {
		const projectName = 'test-remove-pnpm-package-manager';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				packageManager: 'pnpm@11.16.0',
				'create-template-project': {template: 'cli'},
			}),
		);

		await generateProject(
			createProjectOptions({
				template: 'cli',
				projectName,
				packageManager: 'pnpm',
				directory: projectPath,
				update: true,
			}),
		);

		const pkg = await readPackageJson(projectPath);
		expect(pkg.packageManager).toBeUndefined();
	});

	it('should create package-manager specific config for non-pnpm projects', async () => {
		const npmProjectPath = path.join(tmpDir, 'test-npm-config');
		await generateProject(
			createProjectOptions({
				template: 'cli',
				projectName: 'test-npm-config',
				packageManager: 'npm',
				directory: npmProjectPath,
				update: false,
			}),
		);
		await expect(fs.readFile(path.join(npmProjectPath, '.npmrc'), 'utf8')).resolves.toBe('min-release-age=1\n');

		const yarnProjectPath = path.join(tmpDir, 'test-yarn-config');
		await generateProject(
			createProjectOptions({
				template: 'cli',
				projectName: 'test-yarn-config',
				packageManager: 'yarn',
				directory: yarnProjectPath,
				update: false,
			}),
		);
		await expect(fs.readFile(path.join(yarnProjectPath, '.npmrc'), 'utf8')).resolves.toBe('');
		await expect(fs.readFile(path.join(yarnProjectPath, '.yarnrc.yml'), 'utf8')).resolves.toBe('npmMinimalAgeGate: "1d"\n');
	});

	it('should preserve existing .npmrc for pnpm projects on update', async () => {
		const projectName = 'test-preserve-pnpm-npmrc';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, '.npmrc'), 'strict-peer-dependencies=false\n');
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);

		await expect(fs.readFile(path.join(projectPath, '.npmrc'), 'utf8')).resolves.toBe('strict-peer-dependencies=false\n');
	});

	it('should handle --update flag', async () => {
		const projectName = 'test-update-project';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				version: '1.0.0',
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			createGithubRepository: false,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.version).toBe('1.0.0');
	});

	it('should preserve matching tRPC versions when updating a project that uses the classic client', async () => {
		const projectName = 'test-classic-trpc';
		const projectPath = path.join(tmpDir, projectName);
		const dependencies = {
			'@trpc/client': '11.19.0',
			'@trpc/server': '11.19.0',
			'@trpc/react-query': '11.19.0',
		};
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({name: projectName, dependencies, 'create-template-project': {template: 'web-fullstack'}}),
		);

		await generateProject(createProjectOptions({template: 'web-fullstack', projectName, directory: projectPath, update: true}));

		const pkg = await readPackageJson(projectPath);
		expect(pkg.dependencies).toMatchObject(dependencies);
		expect(pkg.dependencies).not.toHaveProperty('@trpc/tanstack-react-query');
	});

	it('should preserve adopted web-widget package publish fields and newer dependency versions on update', async () => {
		const projectName = 'test-adopted-widget-package';
		const projectPath = path.join(tmpDir, projectName);
		const dependencyConfigRaw = await fs.readFile(path.resolve(import.meta.dirname, '../config/dependencies.json'), 'utf8');
		const parsedDependencyConfig = JSON.parse(dependencyConfigRaw) as unknown;
		const dependencySchema = z.object({version: z.string()});
		const dependenciesSchema = z.record(z.string(), dependencySchema);
		const dependencyConfig = z.object({dependencies: dependenciesSchema}).parse(parsedDependencyConfig);
		const newerStylelintVersion = getNextMajorVersion(dependencyConfig.dependencies.stylelint.version);
		const newerTsdownVersion = getNextMajorVersion(dependencyConfig.dependencies.tsdown.version);
		await fs.mkdir(projectPath, {recursive: true});
		const existingPackageJson = {
			name: projectName,
			version: '0.2.0',
			description: 'Existing widget package',
			keywords: ['widget'],
			files: ['dist', 'CHANGELOG.md'],
			type: 'module',
			main: './dist/index.mjs',
			module: './dist/index.mjs',
			types: './dist/index.d.mts',
			exports: {
				'.': {
					types: './dist/index.d.mts',
					import: './dist/index.mjs',
					default: './dist/index.mjs',
				},
				'./styles.css': './dist/styles/index.css',
			},
			scripts: {
				lint: 'oxlint',
				ci: 'npm run lint',
			},
			devDependencies: {
				stylelint: newerStylelintVersion,
				tsdown: newerTsdownVersion,
			},
			'create-template-project': {template: 'web-widget'},
		};
		await fs.writeFile(path.join(projectPath, 'package.json'), JSON.stringify(existingPackageJson, null, '\t'));
		const opts = createProjectOptions({
			template: 'web-widget',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);

		const packageRaw = await fs.readFile(path.join(projectPath, 'package.json'), 'utf8');
		const adoptedWidgetPackageSchema = packageJsonSchema.extend({
			exports: z.record(z.string(), z.unknown()),
			private: z.boolean(),
			peerDependencies: z.record(z.string(), z.string()),
		});
		const packageJson = adoptedWidgetPackageSchema.parse(JSON.parse(packageRaw));
		expect(packageJson.exports).toHaveProperty('./styles.css', './dist/styles/index.css');
		expect(packageJson.exports).not.toHaveProperty('./styles/widget.css');
		expect(packageJson.devDependencies.stylelint).toBe(newerStylelintVersion);
		expect(packageJson.devDependencies.tsdown).toBe(newerTsdownVersion);
		expect(packageJson).toMatchObject({private: false});
		expect(packageJson.scripts).toHaveProperty('start', 'vite preview --port 4173 --strictPort');
		expect(packageJson.scripts.ci).toBe('npm run lint');
		expect(packageJson.scripts.verify).toContain('npm run build:lib');
		expect(packageJson.peerDependencies).toHaveProperty('react', '>=18.0.0');
		expect(packageRaw.indexOf('"description"')).toBeLessThan(packageRaw.indexOf('"keywords"'));
		expect(packageRaw.indexOf('"exports"')).toBeLessThan(packageRaw.indexOf('"scripts"'));
	});

	it('should handle gh repo create failure', async () => {
		const projectName = 'test-github-fail';
		const projectPath = path.join(tmpDir, projectName);
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'gh' && args[0] === 'repo') {
				throw new Error('GH failed');
			}
			return {stdout: '', stderr: ''};
		});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			createGithubRepository: true,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to create/push GitHub repository'));
	});

	it('should handle merge conflicts', async () => {
		const projectName = 'test-merge-conflict';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'tsconfig.json'), 'old');
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'merge-file') {
				throw createExitCodeError('conflict', 1);
			}
			return {stdout: '', stderr: ''};
		});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('Conflict: tsconfig.json'));
	});

	it('should handle other merge errors', async () => {
		const projectName = 'test-merge-error';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'tsconfig.json'), 'old');
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'merge-file') {
				throw new Error('fatal');
			}
			return {stdout: '', stderr: ''};
		});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining('Failed to merge'));
	});

	it('should handle verify script failure', async () => {
		const projectName = 'test-verify-fail';
		const projectPath = path.join(tmpDir, projectName);
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'npm' && args[1] === 'verify') {
				throw new Error('fail');
			}
			return {stdout: '', stderr: ''};
		});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
			build: true,
		});
		await expect(generateProject(opts)).rejects.toThrow(/Failed to run verify script:?/u);
		expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining('fail'));
	});

	it('should skip git init if already exists', async () => {
		const projectName = 'test-git-exists';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(path.join(projectPath, '.git'), {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(execa).not.toHaveBeenCalledWith('git', ['init', '--initial-branch=main'], expect.anything());
	});

	it('should handle programmatic files', async () => {
		const projectName = 'test-prog';
		const projectPath = path.join(tmpDir, projectName);
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'p.txt', content: 'hello'}],
				templateDir: undefined,
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		await expect(fs.readFile(path.join(projectPath, 'p.txt'), 'utf8')).resolves.toBe('hello');
	});

	it('should handle programmatic update merge', async () => {
		const projectName = 'test-prog-update';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'p.txt'), 'old');
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'p.txt', content: 'new'}],
				templateDir: undefined,
			}),
		);
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(execa).toHaveBeenCalledWith('git', ['merge-file', path.join(projectPath, 'p.txt'), expect.anything(), expect.anything()], expect.anything());
	});

	it('should skip programmatic files if identical', async () => {
		const projectName = 'test-prog-ident';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'p.txt'), 'same');
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'p.txt', content: 'same'}],
				templateDir: undefined,
			}),
		);
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(execa).not.toHaveBeenCalledWith('git', ['merge-file', expect.anything(), expect.anything(), expect.anything()]);
	});

	it('should handle npm install failure', async () => {
		const projectName = 'test-inst-fail';
		const projectPath = path.join(tmpDir, projectName);
		setExecaMock((cmd: string) => {
			if (cmd === 'npm') {
				throw new Error('inst fail');
			}
			return {stdout: '', stderr: ''};
		});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
			build: true,
		});
		await expect(generateProject(opts)).rejects.toThrow(/Failed to install dependencies:?/u);
		expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining('inst fail'));
	});

	it('should install pnpm projects with registry metadata compatibility config', async () => {
		const projectName = 'test-pnpm-install-config';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: false,
			build: true,
		});

		await generateProject(opts);

		expect(execa).toHaveBeenCalledWith('pnpm', ['install', '--config.resolution-mode=highest', '--config.node-linker=hoisted'], expect.anything());
	});

	it('should handle format failure', async () => {
		const projectName = 'test-format-fail';
		const projectPath = path.join(tmpDir, projectName);
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'npm' && args[1] === 'format') {
				throw new Error('format fail');
			}
			return {stdout: '', stderr: ''};
		});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
			build: true,
		});
		// We need to make sure format script exists in the package
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {
					format: 'oxfmt --write .',
					verify: 'npm run lint && npm run test',
				},
				files: [],
				templateDir: undefined,
			}),
		);

		await generateProject(opts);
		// Should NOT throw but log error
		// eslint-disable-next-line @typescript-eslint/unbound-method
		expect(spinnerMock.stop).toHaveBeenCalledWith('Failed to format files.');
	});

	it('should handle programmatic update conflict', async () => {
		const projectName = 'test-prog-conflict';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'p.txt'), 'old');
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'p.txt', content: 'new'}],
				templateDir: undefined,
			}),
		);
		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'merge-file') {
				throw createExitCodeError('conflict', 1);
			}
			return {stdout: '', stderr: ''};
		});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('Conflict: p.txt'));
	});

	it('should handle programmatic update returning updated', async () => {
		const projectName = 'test-prog-updated';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'p.txt'), 'old');
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'p.txt', content: 'new'}],
				templateDir: undefined,
			}),
		);
		// Mock file write after git merge-file to match template
		setExecaMock(async (cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'merge-file') {
				await fs.writeFile(args[1], 'new');
				return {stdout: '', stderr: ''};
			}
			return {stdout: '', stderr: ''};
		});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		await generateProject(opts);
		expect(p.log.info).toHaveBeenCalledWith(expect.stringContaining('Updated: p.txt'));
	});

	it('should allow showing an individual file diff before applying update', async () => {
		const previousNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = 'development';
		const projectName = 'test-dry-run';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, '.gitignore'), 'node_modules\n');
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli', githubUsername: 'test-user'},
			}),
		);

		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
		});
		vi.mocked(p.select).mockResolvedValueOnce('.gitignore').mockResolvedValueOnce('show-diff').mockResolvedValueOnce('continue-update');

		try {
			await generateProject(opts);
			const gitignoreAfter = await fs.readFile(path.join(projectPath, '.gitignore'), 'utf8');
			expect(gitignoreAfter).toBeTypeOf('string');
			expect(p.select).toHaveBeenCalledWith(expect.objectContaining({message: 'Choose file to inspect or sync:'}));
			expect(p.select).toHaveBeenCalledWith(expect.objectContaining({message: 'Choose action for .gitignore:'}));
			expect(p.confirm).not.toHaveBeenCalled();
			expect(p.note).toHaveBeenCalledWith(expect.stringContaining('--- a/.gitignore'), 'Diff preview: .gitignore');
		} finally {
			process.env.NODE_ENV = previousNodeEnv;
		}
	});

	it('should show missing starter files as skipped during update', async () => {
		const previousNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = 'development';
		const projectName = 'test-update-skip-starter';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				files: [{path: 'tests/e2e/example.e2e-test.ts', content: 'test'}],
				templateDir: undefined,
			}),
		);
		vi.mocked(p.select).mockResolvedValueOnce('continue-update');

		try {
			await generateProject(
				createProjectOptions({
					template: 'cli',
					projectName,
					directory: projectPath,
					update: true,
				}),
			);

			const starterFileExists = await pathExists(path.join(projectPath, 'tests/e2e/example.e2e-test.ts'));
			if (starterFileExists) {
				throw new Error('Starter file should be skipped during update.');
			}
			expect(p.note).toHaveBeenCalledWith(
				expect.stringContaining('SKIP     tests/e2e/example.e2e-test.ts - Starter/example project file - available but skipped during update'),
				expect.stringContaining('Planned changes'),
			);
		} finally {
			process.env.NODE_ENV = previousNodeEnv;
		}
	});

	it('should show optional workflows as skipped during update', async () => {
		const previousNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = 'development';
		const projectName = 'test-update-skip-optional-workflow';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				files: [{path: '.github/workflows/pages.yml', content: 'name: Pages\n'}],
				templateDir: undefined,
			}),
		);
		vi.mocked(p.select).mockResolvedValueOnce('continue-update');

		try {
			await generateProject(
				createProjectOptions({
					template: 'cli',
					projectName,
					directory: projectPath,
					update: true,
				}),
			);

			const workflowExists = await pathExists(path.join(projectPath, '.github/workflows/pages.yml'));
			if (workflowExists) {
				throw new Error('Optional workflow should be skipped during update.');
			}
			expect(p.note).toHaveBeenCalledWith(
				expect.stringContaining('SKIP     .github/workflows/pages.yml - Optional capability file - available but skipped during update'),
				expect.stringContaining('Planned changes'),
			);
		} finally {
			process.env.NODE_ENV = previousNodeEnv;
		}
	});

	it('should throw if directory exists and no update', async () => {
		const projectName = 'test-exists-error';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
		});
		await expect(generateProject(opts)).rejects.toThrow('already exists');
	});

	it('should scaffold web-fullstack scripts for yarn explicitly', async () => {
		const projectName = 'test-yarn-scripts';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-fullstack',
			projectName,
			packageManager: 'yarn',
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.scripts.test).toBe('yarn run test --workspaces');
		expect(pkg.scripts.build).toBe('yarn run build --workspaces');
	});

	it('should create GENERATED.md and show success message', async () => {
		const projectName = 'test-summary';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		expect(p.log.success).toHaveBeenCalledWith(
			expect.stringContaining(`Project "${projectName}" scaffolded successfully in ${projectPath}. A detailed setup guide has been generated at GENERATED.md`),
		);
		const generatedMd = await fs.readFile(path.join(projectPath, 'GENERATED.md'), 'utf8');
		expect(generatedMd).toContain(`# 🚀 Project Setup Guide: ${projectName}`);
		expect(generatedMd).toContain('## 📋 Initialization Checklist');
		expect(generatedMd).toContain('## ⏭️ Complete Skipped Steps Manually');
		expect(generatedMd).toContain(`gh repo create ${projectName} --public --source=. --remote=origin --push`);
	});

	it('should create GENERATED.md even when progress is false', async () => {
		const projectName = 'test-no-summary-no-progress';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
			progress: false,
		});
		await generateProject(opts);
		await expect(pathExists(path.join(projectPath, 'GENERATED.md'))).resolves.toBe(true);
	});

	it('should not show progress when progress is false', async () => {
		const projectName = 'test-no-progress';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: false,
			progress: false,
		});
		await generateProject(opts);
		// eslint-disable-next-line @typescript-eslint/unbound-method
		expect(spinnerMock.start).not.toHaveBeenCalled();
		expect(p.note).not.toHaveBeenCalled();
	});

	it('should transform workspace scripts to pnpm recursive run', async () => {
		const projectName = 'test-pnpm-scripts';
		const projectPath = path.join(tmpDir, projectName);
		const opts = createProjectOptions({
			template: 'web-fullstack',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: false,
		});
		await generateProject(opts);
		const pkg = await readPackageJson(projectPath);
		expect(pkg.scripts.test).toBe('pnpm -r run test');
		expect(pkg.scripts.build).toBe('pnpm -r run build');
		expect(pkg.scripts.dev).toBe('pnpm -r run dev');
		expect(pkg.workspaces).toBeUndefined(); // Deleted for pnpm
	});

	it('should handle deleting files during update if no longer required', async () => {
		const projectName = 'delete-update-test';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		// Create a file that should be deleted (e.g., vitest.config.ts for cli template)
		await fs.writeFile(path.join(projectPath, 'vitest.config.ts'), 'content');

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		await expect(pathExists(path.join(projectPath, 'vitest.config.ts'))).resolves.not.toBe(true);
	});

	it('should handle deleting programmatic files during update if no longer required', async () => {
		const projectName = 'delete-prog-update-test';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		// vitest.config.ts is NOT required for cli
		await fs.writeFile(path.join(projectPath, 'vitest.config.ts'), 'content');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'vitest.config.ts', content: 'test'}],
				templateDir: undefined,
			}),
		);

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		await expect(pathExists(path.join(projectPath, 'vitest.config.ts'))).resolves.not.toBe(true);
	});

	it('should handle skipping seed files and markdown files during update', async () => {
		const projectName = 'skip-seed-test';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.mkdir(path.join(projectPath, 'src'), {recursive: true});
		await fs.writeFile(path.join(projectPath, 'src/main.ts'), 'my code');
		await fs.writeFile(path.join(projectPath, 'README.md'), 'my readme');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [
					{path: 'src/main.ts', content: 'template code'},
					{path: 'README.md', content: 'template readme'},
				],
				templateDir: undefined,
			}),
		);

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'src/main.ts'), 'utf8');
		expect(content).toBe('my code');

		const readme = await fs.readFile(path.join(projectPath, 'README.md'), 'utf8');
		expect(readme).toBe('my readme');
	});

	it('should cover isSeedFile branches', () => {
		expect(isSeedFile('src/index.ts')).toBe(true);
		expect(isSeedFile('client/src/main.ts')).toBe(true);
		expect(isSeedFile('server/src/main.ts')).toBe(true);
		expect(isSeedFile('backend/src/main.ts')).toBe(true);
		expect(isSeedFile('frontend/src/main.ts')).toBe(true);
		expect(isSeedFile('index.html')).toBe(true);
		expect(isSeedFile('App.tsx')).toBe(true);
		expect(isSeedFile('main.tsx')).toBe(true);
		expect(isSeedFile('index.tsx')).toBe(true);
		expect(isSeedFile('README.md')).toBe(true);
		expect(isSeedFile('package.json')).not.toBe(true);
		expect(isSeedFile('src.ts')).not.toBe(true);
	});

	it('should handle updating pnpm-workspace.yaml when content changes', async () => {
		const projectName = 'pnpm-ws-update-test';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'pnpm-workspace.yaml'), 'old content');

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'web-fullstack'},
			}),
		);
		const opts = createProjectOptions({
			template: 'web-fullstack',
			projectName,
			packageManager: 'pnpm',
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'pnpm-workspace.yaml'), 'utf8');
		expect(content).toContain('packages:');
		expect(content).not.toBe('old content');
	});

	it('should include "lcov" reporter in all vitest/vite coverage configurations', async () => {
		const templates = ['cli', 'web-vanilla', 'web-widget', 'web-app', 'web-fullstack'] as const;

		await Promise.all(
			templates.map(async (template) => {
				const projectName = `test-lcov-${template}`;
				const projectPath = path.join(tmpDir, projectName);
				const opts = createProjectOptions({
					template,
					projectName,
					directory: projectPath,
					update: false,
					progress: false,
				});
				await generateProject(opts);

				const configFiles = [
					path.join(projectPath, 'vite.config.ts'),
					path.join(projectPath, 'vitest.config.ts'),
					path.join(projectPath, 'client/vite.config.ts'),
					path.join(projectPath, 'server/vite.config.ts'),
				];

				await Promise.all(
					configFiles.map(async (configFile) => {
						if (!(await pathExists(configFile))) {
							return;
						}

						const content = await fs.readFile(configFile, 'utf8');
						if (!content.includes('coverage:')) {
							return;
						}

						// Ensure "lcov" is present if "coverage" is configured
						expect(content).toContain("'lcov'");
					}),
				);
			}),
		);

		// Also check the root vite.config.ts of THIS project
		const rootConfig = path.resolve(__dirname, '../../vite.config.ts');
		const rootContent = await fs.readFile(rootConfig, 'utf8');
		expect(rootContent).toContain("'lcov'");
	});

	it('should scaffold the dependency release script for every template', async () => {
		const templates = ['cli', 'web-vanilla', 'web-widget', 'web-app', 'web-fullstack'] as const;

		await Promise.all(
			templates.map(async (template) => {
				const projectName = `test-dependencies-release-${template}`;
				const projectPath = path.join(tmpDir, projectName);
				await generateProject(
					createProjectOptions({
						template,
						projectName,
						directory: projectPath,
						update: false,
						progress: false,
					}),
				);

				const scriptPath = path.join(projectPath, 'scripts/dependencies-release.ts');
				await expect(pathExists(scriptPath)).resolves.toBe(true);

				const scriptContent = await fs.readFile(scriptPath, 'utf8');
				expect(scriptContent).toContain('update-dependencies.yml');
				expect(scriptContent).not.toContain('{{');
				// Template workflows declare no workflow_dispatch inputs.
				expect(scriptContent).not.toContain('min-release-age');

				const pkg = await readPackageJson(projectPath);
				expect(pkg.scripts['dependencies-release']).toBe('node scripts/dependencies-release.ts');

				// The script is only type-checked and linted when it is part of the program.
				const tsconfig = await fs.readFile(path.join(projectPath, 'tsconfig.json'), 'utf8');
				expect(tsconfig).toContain('"scripts/**/*"');
			}),
		);
	});

	it('should overwrite oxc.config.ts on update instead of merging', async () => {
		const projectName = 'test-owr-oxc-config';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'oxc.config.ts'), 'old config');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'oxc.config.ts', content: 'new template config'}],
				templateDir: undefined,
			}),
		);

		setExecaMock((cmd: string, args: string[] = []) => {
			if (cmd === 'git' && args[0] === 'merge-file') {
				throw new Error('merge-file should not be called for oxc.config.ts');
			}
			return {stdout: '', stderr: ''};
		});

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'oxc.config.ts'), 'utf8');
		expect(content).toBe('new template config');
	});

	it('should preserve oxlint.config.ts on update', async () => {
		const projectName = 'test-skip-oxlint';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'oxlint.config.ts'), 'user custom config');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'oxlint.config.ts', content: 'template config override'}],
				templateDir: undefined,
			}),
		);

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'oxlint.config.ts'), 'utf8');
		expect(content).toBe('user custom config');
	});

	it('should preserve oxfmt.config.ts on update', async () => {
		const projectName = 'test-skip-oxfmt';
		const projectPath = path.join(tmpDir, projectName);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'oxfmt.config.ts'), 'user custom config');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [{path: 'oxfmt.config.ts', content: 'template config override'}],
				templateDir: undefined,
			}),
		);

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'oxfmt.config.ts'), 'utf8');
		expect(content).toBe('user custom config');
	});

	it('should preserve physical stylelint.config.js on update', async () => {
		const projectName = 'test-skip-stylelint';
		const projectPath = path.join(tmpDir, projectName);
		const templatePath = path.join(tmpDir, `${projectName}-template`);
		await fs.mkdir(projectPath, {recursive: true});
		await fs.mkdir(templatePath, {recursive: true});
		await fs.writeFile(path.join(projectPath, 'stylelint.config.js'), 'user custom config');
		await fs.writeFile(path.join(templatePath, 'stylelint.config.js'), 'template config override');

		vi.mocked(getBaseTemplate).mockReturnValue(
			templateDefinitionFactory({
				name: 'base',
				dependencies: {},
				devDependencies: {},
				scripts: {},
				files: [],
				templateDir: templatePath,
			}),
		);

		await fs.writeFile(
			path.join(projectPath, 'package.json'),
			JSON.stringify({
				name: projectName,
				'create-template-project': {template: 'cli'},
			}),
		);
		const opts = createProjectOptions({
			template: 'cli',
			projectName,
			directory: projectPath,
			update: true,
			progress: false,
		});

		await generateProject(opts);
		const content = await fs.readFile(path.join(projectPath, 'stylelint.config.js'), 'utf8');
		expect(content).toBe('user custom config');
	});
});
