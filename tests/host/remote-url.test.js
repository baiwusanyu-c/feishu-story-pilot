// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isHttpRemote, parseRemoteUrl } from '../../src/host/remote-url.js';

describe('parseRemoteUrl', () => {
  it('routes codeup https remotes to yunxiao with org, orgId and the rest of the path as repo', () => {
    const multi = parseRemoteUrl(
      'https://codeup.aliyun.com/6489c0a1d2963c5649be4bc5/bigdata/Frontend/panda-claw-web.git',
    );
    expect(multi).toMatchObject({
      host: 'codeup.aliyun.com',
      platform: 'yunxiao',
      org: '6489c0a1d2963c5649be4bc5',
      orgId: '6489c0a1d2963c5649be4bc5',
      owner: '6489c0a1d2963c5649be4bc5',
      repo: 'bigdata/Frontend/panda-claw-web',
      repoName: 'panda-claw-web',
    });
    expect(multi.remoteUrl).toBe(
      'https://codeup.aliyun.com/6489c0a1d2963c5649be4bc5/bigdata/Frontend/panda-claw-web.git',
    );

    const single = parseRemoteUrl('https://codeup.aliyun.com/my-org/demo-repo.git');
    expect(single).toMatchObject({
      platform: 'yunxiao',
      host: 'codeup.aliyun.com',
      org: 'my-org',
      orgId: 'my-org',
      repo: 'demo-repo',
      repoName: 'demo-repo',
    });
  });

  it('handles codeup ssh remotes, subdomains and an org-only path', () => {
    const ssh = parseRemoteUrl('git@codeup.aliyun.com:org-1/team/demo-app.git');
    expect(ssh).toMatchObject({
      platform: 'yunxiao',
      host: 'codeup.aliyun.com',
      org: 'org-1',
      orgId: 'org-1',
      repo: 'team/demo-app',
      repoName: 'demo-app',
      remoteUrl: 'ssh://git@codeup.aliyun.com:org-1/team/demo-app.git',
    });

    const sub = parseRemoteUrl('https://x.codeup.aliyun.com/org/repo');
    expect(sub).toMatchObject({ platform: 'yunxiao', host: 'x.codeup.aliyun.com', org: 'org', repo: 'repo' });

    const orgOnly = parseRemoteUrl('https://codeup.aliyun.com/org-only');
    expect(orgOnly).toMatchObject({
      platform: 'yunxiao',
      org: 'org-only',
      orgId: 'org-only',
      repo: null,
      owner: 'org-only',
      repoName: 'org-only',
    });
  });

  it('routes GitHub https/ssh/subdomain remotes and splits owner/repo', () => {
    const https = parseRemoteUrl('https://github.com/acme/demo-app.git');
    expect(https).toMatchObject({
      platform: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'acme/demo-app',
      repoName: 'demo-app',
      org: null,
      orgId: null,
    });

    const ssh = parseRemoteUrl('git@github.com:baiwusanyu-c/liquid-verre-rs.git');
    expect(ssh).toMatchObject({
      platform: 'github',
      host: 'github.com',
      owner: 'baiwusanyu-c',
      repo: 'baiwusanyu-c/liquid-verre-rs',
      repoName: 'liquid-verre-rs',
      remoteUrl: 'ssh://git@github.com:baiwusanyu-c/liquid-verre-rs.git',
    });

    const www = parseRemoteUrl('https://www.github.com/acme/demo');
    expect(www).toMatchObject({ platform: 'github', owner: 'acme', repo: 'acme/demo' });

    const orgOnly = parseRemoteUrl('https://github.com/acme');
    expect(orgOnly).toMatchObject({ platform: 'github', owner: 'acme', repo: null, repoName: null });
  });

  it('strips embedded credentials, query strings and fragments from the stored remoteUrl', () => {
    const withCreds = parseRemoteUrl('https://user:secret-token@github.com/acme/demo.git');
    expect(withCreds.remoteUrl).not.toContain('secret-token');
    expect(withCreds.remoteUrl).not.toContain('user:');
    expect(withCreds.remoteUrl).toBe('https://github.com/acme/demo.git');
    expect(withCreds).toMatchObject({ platform: 'github', owner: 'acme', repo: 'acme/demo' });

    const noisy = parseRemoteUrl('https://github.com/acme/demo.git?ref=main#readme');
    expect(noisy.remoteUrl).toBe('https://github.com/acme/demo.git');
    expect(noisy.platform).toBe('github');
  });

  it('decodes path segments, strips trailing slashes and tolerates malformed percent escapes', () => {
    const spaced = parseRemoteUrl('https://codeup.aliyun.com/org/repo%20name/');
    expect(spaced.repo).toBe('repo name');
    expect(spaced.repoName).toBe('repo name');

    const malformed = parseRemoteUrl('https://codeup.aliyun.com/org/%E0%A4%A');
    expect(malformed.platform).toBe('yunxiao');
    expect(malformed.repo).toBe('%E0%A4%A');

    const upperGit = parseRemoteUrl('https://github.com/acme/demo.GIT');
    expect(upperGit.repo).toBe('acme/demo');
  });

  it('returns an unsupported shape for other hosts, empty input and invalid remotes', () => {
    expect(parseRemoteUrl('https://gitlab.com/a/b.git').platform).toBe('unsupported');
    expect(parseRemoteUrl('https://gitlab.com/a/b.git').org).toBeNull();
    expect(parseRemoteUrl('')).toMatchObject({
      remoteUrl: '',
      host: '',
      platform: 'unsupported',
      org: null,
      orgId: null,
      repo: null,
      owner: null,
      repoName: null,
    });
    expect(parseRemoteUrl(null).platform).toBe('unsupported');
    expect(parseRemoteUrl('not a url').platform).toBe('unsupported');
    expect(parseRemoteUrl('not a url').remoteUrl).toBe('not a url');
    expect(parseRemoteUrl('C:\\repos\\demo').platform).toBe('unsupported');
  });

  it('handles host-only remotes with an empty path', () => {
    expect(parseRemoteUrl('https://codeup.aliyun.com/')).toMatchObject({
      platform: 'yunxiao',
      host: 'codeup.aliyun.com',
      org: null,
      orgId: null,
      repo: null,
      owner: null,
      repoName: null,
    });
    expect(parseRemoteUrl('https://github.com/')).toMatchObject({
      platform: 'github',
      host: 'github.com',
      owner: null,
      repo: null,
      repoName: null,
    });
  });
});

describe('isHttpRemote', () => {
  it('is true only for http(s) remotes', () => {
    expect(isHttpRemote('https://github.com/acme/demo.git')).toBe(true);
    expect(isHttpRemote('http://codeup.aliyun.com/org/repo')).toBe(true);
    expect(isHttpRemote('git@github.com:acme/demo.git')).toBe(false);
    expect(isHttpRemote('')).toBe(false);
    expect(isHttpRemote(null)).toBe(false);
  });
});
