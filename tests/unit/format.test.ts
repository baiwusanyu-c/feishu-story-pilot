import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCEPTANCE_CHIP,
  AGENT_LABELS,
  API_MODE_LABELS,
  API_SOURCE_HINTS,
  API_SOURCE_LABELS,
  APPROVAL_CHIP,
  CONNECTOR_DESCRIPTIONS,
  CONNECTOR_ICONS,
  CONNECTOR_LABELS,
  CONNECTOR_STATUS_CHIP,
  EXECUTION_CHIP,
  NODE_LABEL,
  PLATFORM_LABELS,
  SELF_CHECK_CHIP,
  SKILL_DEPENDENCIES,
  SKILL_NAMES,
  SKILL_STAGE_LABELS,
  TASK_TYPE_LABELS,
  agentLabel,
  apiSourceLabel,
  countWaitingIterations,
  formatDateTime,
  formatHours,
  formatShortDate,
  parseVerificationPoints,
  platformLabel,
  plural,
  prettyJson,
  relativeTime,
  shortPath,
  shortSha,
  truncate,
} from '@/lib/format';

afterEach(() => {
  vi.useRealTimers();
});

describe('label maps', () => {
  it('covers every agent, platform, api source, connector, skill and node', () => {
    expect(AGENT_LABELS).toEqual({ dsh: 'DSH', claude: 'Claude Code', codex: 'Codex' });
    expect(PLATFORM_LABELS).toEqual({ yunxiao: '云效', github: 'GitHub', unsupported: '未支持的远端' });
    expect(Object.keys(API_SOURCE_LABELS).sort()).toEqual(['apifox', 'feishu-doc', 'infer', 'local-md', 'yunxiao']);
    expect(Object.keys(API_SOURCE_HINTS).sort()).toEqual(['apifox', 'feishu-doc', 'infer', 'local-md', 'yunxiao']);
    expect(API_MODE_LABELS).toEqual({ mock: 'Mock', real: '真实接口' });
    expect(Object.keys(CONNECTOR_LABELS).sort()).toEqual(['apifox', 'feishuDoc', 'feishuProject', 'github', 'yunxiao']);
    expect(Object.keys(CONNECTOR_DESCRIPTIONS).sort()).toEqual(Object.keys(CONNECTOR_LABELS).sort());
    expect(Object.keys(CONNECTOR_ICONS).sort()).toEqual(Object.keys(CONNECTOR_LABELS).sort());
    expect(Object.keys(SKILL_NAMES).sort()).toEqual([
      'api-apifox',
      'api-feishu-doc',
      'api-infer',
      'api-local-md',
      'api-yunxiao',
      'story-clarify',
    ]);
    expect(Object.keys(SKILL_STAGE_LABELS).sort()).toEqual(Object.keys(SKILL_NAMES).sort());
    expect(Object.keys(SKILL_DEPENDENCIES).sort()).toEqual(Object.keys(SKILL_NAMES).sort());
    expect(TASK_TYPE_LABELS.page).toBe('页面');
    expect(Object.keys(NODE_LABEL)).toEqual([
      'clarify',
      'design',
      'api',
      'implement',
      'accept',
      'self-check',
      'recovery',
      'submit',
    ]);
  });

  it('exposes chip maps for every status', () => {
    expect(APPROVAL_CHIP.pending).toEqual({ label: '待审批', tone: 'amber' });
    expect(APPROVAL_CHIP.approved).toEqual({ label: '已通过', tone: 'green' });
    expect(APPROVAL_CHIP.rejected).toEqual({ label: '已退回', tone: 'red' });
    expect(Object.keys(EXECUTION_CHIP)).toHaveLength(8);
    expect(EXECUTION_CHIP.reworking).toEqual({ label: '返工中', tone: 'blue' });
    expect(Object.keys(ACCEPTANCE_CHIP)).toEqual(['pending', 'passed', 'rejected', 'reworking']);
    expect(Object.keys(SELF_CHECK_CHIP)).toEqual(['not_started', 'running', 'passed', 'failed', 'interrupted']);
    expect(CONNECTOR_STATUS_CHIP.unconfigured).toEqual({ label: '未配置', tone: 'neutral' });
    expect(CONNECTOR_STATUS_CHIP.connected.tone).toBe('green');
    expect(CONNECTOR_STATUS_CHIP.auth_failed.tone).toBe('red');
    expect(CONNECTOR_STATUS_CHIP.permission_denied.tone).toBe('red');
    expect(CONNECTOR_STATUS_CHIP.unreachable.tone).toBe('amber');
    expect(CONNECTOR_STATUS_CHIP.unknown.tone).toBe('neutral');
  });

  it('falls back to the raw id for unknown labels', () => {
    expect(agentLabel('dsh')).toBe('DSH');
    expect(agentLabel('custom' as never)).toBe('custom');
    expect(platformLabel('github')).toBe('GitHub');
    expect(platformLabel('custom' as never)).toBe('custom');
    expect(apiSourceLabel('infer')).toBe('PRD + 项目代码推导');
    expect(apiSourceLabel('custom' as never)).toBe('custom');
  });
});

describe('formatHours', () => {
  it('formats positive and fractional hours with one decimal', () => {
    expect(formatHours(1)).toBe('1.0h');
    expect(formatHours(2.5)).toBe('2.5h');
    expect(formatHours(0.25)).toBe('0.3h');
    expect(formatHours('3' as unknown as number)).toBe('3.0h');
  });

  it('returns 0h for non-positive, non-finite and missing values', () => {
    expect(formatHours(null)).toBe('0h');
    expect(formatHours(undefined)).toBe('0h');
    expect(formatHours(0)).toBe('0h');
    expect(formatHours(-2)).toBe('0h');
    expect(formatHours(Number.NaN)).toBe('0h');
    expect(formatHours(Number.POSITIVE_INFINITY)).toBe('0h');
  });
});

describe('formatDateTime', () => {
  it('formats ISO timestamps in zh-CN local time', () => {
    expect(formatDateTime('2026-12-29T05:10:00.000Z', 'UTC')).toBe('2026-12-29 05:10');
    expect(formatDateTime('2026-12-29T13:10:00+08:00', 'Asia/Shanghai')).toBe('2026-12-29 13:10');
    // Without a time zone the local zone is used; just make sure the shape is stable.
    expect(formatDateTime('2026-12-29T05:10:00.000Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('returns an em dash for missing or invalid values', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime('')).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
  });

  it('falls back to the raw UTC slice for an invalid time zone', () => {
    expect(formatDateTime('2026-12-29T05:10:00.000Z', 'Not/AZone')).toBe('2026-12-29 05:10');
  });
});

describe('formatShortDate', () => {
  it('formats month/day hour:minute', () => {
    expect(formatShortDate('2026-12-29T05:10:00.000Z', 'UTC')).toBe('12-29 05:10');
    expect(formatShortDate('2026-12-29T13:10:00+08:00', 'Asia/Shanghai')).toBe('12-29 13:10');
  });

  it('returns an em dash for missing or invalid values', () => {
    expect(formatShortDate(null)).toBe('—');
    expect(formatShortDate(undefined)).toBe('—');
    expect(formatShortDate('bad')).toBe('—');
  });

  it('falls back to the raw UTC slice for an invalid time zone', () => {
    expect(formatShortDate('2026-12-29T05:10:00.000Z', 'Not/AZone')).toBe('12-29 05:10');
  });
});

describe('relativeTime', () => {
  const now = Date.parse('2026-12-29T12:00:00.000Z');

  it('returns an em dash for missing or invalid values', () => {
    expect(relativeTime(null, now)).toBe('—');
    expect(relativeTime(undefined, now)).toBe('—');
    expect(relativeTime('not-a-date', now)).toBe('—');
  });

  it('formats under a minute as just now', () => {
    expect(relativeTime(new Date(now - 20_000).toISOString(), now)).toBe('刚刚');
    expect(relativeTime(new Date(now).toISOString(), now)).toBe('刚刚');
  });

  it('treats future timestamps as just now', () => {
    expect(relativeTime(new Date(now + 5 * 60_000).toISOString(), now)).toBe('刚刚');
  });

  it('formats minutes, hours and days', () => {
    expect(relativeTime(new Date(now - 60_000).toISOString(), now)).toBe('1 分钟前');
    expect(relativeTime(new Date(now - 18 * 60_000).toISOString(), now)).toBe('18 分钟前');
    expect(relativeTime(new Date(now - 59 * 60_000).toISOString(), now)).toBe('59 分钟前');
    expect(relativeTime(new Date(now - 60 * 60_000).toISOString(), now)).toBe('1 小时前');
    expect(relativeTime(new Date(now - 2 * 60 * 60_000).toISOString(), now)).toBe('2 小时前');
    expect(relativeTime(new Date(now - 23 * 60 * 60_000).toISOString(), now)).toBe('23 小时前');
    expect(relativeTime(new Date(now - 24 * 60 * 60_000).toISOString(), now)).toBe('1 天前');
    expect(relativeTime(new Date(now - 3 * 24 * 60 * 60_000).toISOString(), now)).toBe('3 天前');
  });

  it('accepts a Date instance and defaults to Date.now()', () => {
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), new Date(now))).toBe('5 分钟前');
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(relativeTime(new Date(now - 90 * 60_000).toISOString())).toBe('1 小时前');
  });
});

describe('shortSha', () => {
  it('returns at most eight characters and an em dash for empty input', () => {
    expect(shortSha('abcdef123456')).toBe('abcdef12');
    expect(shortSha('abcdef12')).toBe('abcdef12');
    expect(shortSha('abc')).toBe('abc');
    expect(shortSha('')).toBe('—');
    expect(shortSha(null)).toBe('—');
    expect(shortSha(undefined)).toBe('—');
  });
});

describe('shortPath', () => {
  it('keeps short paths and elides long ones from the start', () => {
    expect(shortPath('D:/a/b', 42)).toBe('D:/a/b');
    expect(shortPath(null)).toBe('');
    expect(shortPath(undefined)).toBe('');
    const long = 'D:/very/long/path/that/exceeds/the/limit/file.ts';
    expect(shortPath(long, 10)).toBe(`…${long.slice(-9)}`);
    expect(shortPath(long, 10).length).toBe(10);
    expect(shortPath('abcdef', 6)).toBe('abcdef');
    expect(shortPath('abcdefg', 6)).toBe('…cdefg');
  });

  it('uses 42 as the default limit', () => {
    const raw = 'x'.repeat(42);
    expect(shortPath(raw)).toBe(raw);
    expect(shortPath(`${raw}y`)).toBe(`…${'x'.repeat(40)}y`);
  });
});

describe('truncate', () => {
  it('appends an ellipsis when over the limit', () => {
    expect(truncate('hello', 10)).toBe('hello');
    expect(truncate('hello world', 5)).toBe('hell…');
    expect(truncate(null)).toBe('');
    expect(truncate(undefined)).toBe('');
    expect(truncate('a'.repeat(120))).toBe('a'.repeat(120));
    expect(truncate('a'.repeat(121))).toBe(`${'a'.repeat(119)}…`);
  });
});

describe('plural / countWaitingIterations / prettyJson', () => {
  it('formats plural counts', () => {
    expect(plural(0, '项')).toBe('0 项');
    expect(plural(3, 'tasks')).toBe('3 tasks');
  });

  it('counts only active iterations with a waiting stage', () => {
    expect(
      countWaitingIterations([
        { status: 'active', stages: { clarify: { status: 'waiting' } } },
        { status: 'active', stages: { clarify: { status: 'passed' }, design: { status: 'waiting' } } },
        { status: 'active', stages: { clarify: { status: 'running' } } },
        { status: 'completed', stages: { clarify: { status: 'waiting' } } },
        { status: 'cancelled', stages: { clarify: { status: 'waiting' } } },
        { status: 'active' },
        { status: 'active', stages: { clarify: undefined } },
      ]),
    ).toBe(2);
    expect(countWaitingIterations([])).toBe(0);
  });

  it('pretty prints values and survives circular objects', () => {
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(prettyJson(undefined)).toBeUndefined();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(prettyJson(circular)).toBe('[object Object]');
    expect(prettyJson(1n)).toBe('1');
  });
});

describe('parseVerificationPoints', () => {
  it('strips list markers and blank lines', () => {
    expect(
      parseVerificationPoints(
        [
          '- 第一条',
          '* 第二条',
          '1. 第三条',
          '2、第四条',
          '3) 第五条',
          '4）第六条',
          '  裸文本  ',
          '',
          '   ',
          '  - 缩进列表',
        ].join('\n'),
      ),
    ).toEqual(['第一条', '第二条', '第三条', '第四条', '第五条', '第六条', '裸文本', '缩进列表']);
  });

  it('returns an empty list for blank input', () => {
    expect(parseVerificationPoints('')).toEqual([]);
    expect(parseVerificationPoints('\n\n')).toEqual([]);
  });

  it('keeps interior markers and markdown content intact', () => {
    expect(parseVerificationPoints('- a - b\n- 1.2 版本')).toEqual(['a - b', '1.2 版本']);
  });
});
