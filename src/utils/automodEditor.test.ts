import { addUserToProbation, removeUserFromProbation } from './automodEditor';
import type { AutoModWikiClient } from './automodEditor';

const START_MARKER = '### MODSTEWARD PROBATION \u2014 DO NOT EDIT MANUALLY ###';
const END_MARKER = '### END MODSTEWARD PROBATION ###';

function buildBlock(usernames: string[]): string {
  return [
    START_MARKER,
    '---',
    'author:',
    '  name: [' + usernames.join(', ') + ']',
    'action: filter',
    'action_reason: "ModSteward: probation active"',
    '---',
    END_MARKER,
  ].join('\n');
}

// Stateful wiki client mock — reads and writes to an in-memory string.
function makeWikiClient(initialContent: string): {
  client: AutoModWikiClient;
  getContent: () => string;
  updateWikiPage: jest.Mock;
} {
  let content = initialContent;
  const updateWikiPage = jest.fn().mockImplementation((opts: { content: string }) => {
    content = opts.content;
    return Promise.resolve();
  });
  return {
    client: {
      getWikiPage: jest.fn().mockResolvedValue({ content: initialContent }),
      updateWikiPage,
    },
    getContent: () => content,
    updateWikiPage,
  };
}

// ---------------------------------------------------------------------------
// addUserToProbation
// ---------------------------------------------------------------------------

describe('addUserToProbation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('appends block to empty config', async () => {
    const { client, getContent } = makeWikiClient('');
    const result = await addUserToProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(true);
    const content = getContent();
    expect(content).toContain(START_MARKER);
    expect(content).toContain(END_MARKER);
    expect(content).toContain('name: [user1]');
  });

  it('appends block after existing rules when no ModSteward block present', async () => {
    const existing = '---\ntype: comment\naction: filter\n---\n';
    const { client, getContent } = makeWikiClient(existing);
    const result = await addUserToProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(true);
    const content = getContent();
    expect(content).toContain('type: comment');
    expect(content).toContain(START_MARKER);
    expect(content).toContain('name: [user1]');
    // Existing rules must appear before the ModSteward block
    expect(content.indexOf('type: comment')).toBeLessThan(content.indexOf(START_MARKER));
  });

  it('adds second user to existing block', async () => {
    const existing = buildBlock(['user1']);
    const { client, getContent } = makeWikiClient(existing);
    const result = await addUserToProbation(client, 'testsub', 'user2');

    expect(result.success).toBe(true);
    expect(getContent()).toContain('name: [user1, user2]');
  });

  it('does not duplicate a username already in the block', async () => {
    const existing = buildBlock(['user1']);
    const { client, updateWikiPage } = makeWikiClient(existing);
    const result = await addUserToProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(true);
    const writtenContent: string = updateWikiPage.mock.calls[0][0].content;
    const matches = writtenContent.match(/user1/g) ?? [];
    expect(matches).toHaveLength(1);
  });

  it('preserves content outside the block when adding to existing block', async () => {
    const existing = '---\ntype: comment\naction: filter\n---\n\n' + buildBlock(['user1']);
    const { client, getContent } = makeWikiClient(existing);
    await addUserToProbation(client, 'testsub', 'user2');

    const content = getContent();
    expect(content).toContain('type: comment');
    expect(content).toContain('name: [user1, user2]');
  });

  it('writes the correct reason string', async () => {
    const { client, updateWikiPage } = makeWikiClient('');
    await addUserToProbation(client, 'testsub', 'badactor');

    expect(updateWikiPage).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'ModSteward: added badactor to probation' })
    );
  });

  it('returns { success: false } when wiki fetch fails', async () => {
    const client: AutoModWikiClient = {
      getWikiPage: jest.fn().mockRejectedValue(new Error('network error')),
      updateWikiPage: jest.fn(),
    };
    const result = await addUserToProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(false);
    expect((result as { success: false; reason: string }).reason).toBeTruthy();
    expect(client.updateWikiPage).not.toHaveBeenCalled();
  });

  it('returns { success: false } when wiki write fails', async () => {
    const client: AutoModWikiClient = {
      getWikiPage: jest.fn().mockResolvedValue({ content: '' }),
      updateWikiPage: jest.fn().mockRejectedValue(new Error('permission denied')),
    };
    const result = await addUserToProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(false);
    expect((result as { success: false; reason: string }).reason).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// removeUserFromProbation
// ---------------------------------------------------------------------------

describe('removeUserFromProbation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('removes one user while keeping others in the list', async () => {
    const existing = buildBlock(['user1', 'user2', 'user3']);
    const { client, getContent } = makeWikiClient(existing);
    const result = await removeUserFromProbation(client, 'testsub', 'user2');

    expect(result.success).toBe(true);
    const content = getContent();
    expect(content).toContain('user1');
    expect(content).toContain('user3');
    expect(content).not.toContain('user2');
  });

  it('removes entire ModSteward block when last user is removed', async () => {
    const existing = buildBlock(['user1']);
    const { client, getContent } = makeWikiClient(existing);
    const result = await removeUserFromProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(true);
    const content = getContent();
    expect(content).not.toContain(START_MARKER);
    expect(content).not.toContain(END_MARKER);
  });

  it('preserves rules outside the block when removing the last user', async () => {
    const existing = [
      '---',
      'type: comment',
      'action: filter',
      '---',
      '',
      buildBlock(['user1']),
    ].join('\n');
    const { client, getContent } = makeWikiClient(existing);
    const result = await removeUserFromProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(true);
    const content = getContent();
    expect(content).toContain('type: comment');
    expect(content).not.toContain(START_MARKER);
    expect(content).not.toContain(END_MARKER);
  });

  it('preserves rules that follow the block when removing the last user', async () => {
    const existing = buildBlock(['user1']) + '\n\n---\ntype: link\naction: filter\n---\n';
    const { client, getContent } = makeWikiClient(existing);
    await removeUserFromProbation(client, 'testsub', 'user1');

    expect(getContent()).toContain('type: link');
  });

  it('writes the correct reason string', async () => {
    const existing = buildBlock(['user1']);
    const { client, updateWikiPage } = makeWikiClient(existing);
    await removeUserFromProbation(client, 'testsub', 'user1');

    expect(updateWikiPage).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'ModSteward: removed user1 from probation \u2014 period ended',
      })
    );
  });

  it('returns { success: false } when the ModSteward block is not found', async () => {
    const client: AutoModWikiClient = {
      getWikiPage: jest.fn().mockResolvedValue({ content: '---\ntype: comment\n---\n' }),
      updateWikiPage: jest.fn(),
    };
    const result = await removeUserFromProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(false);
    expect((result as { success: false; reason: string }).reason).toBeTruthy();
    expect(client.updateWikiPage).not.toHaveBeenCalled();
  });

  it('returns { success: false } when wiki fetch fails', async () => {
    const client: AutoModWikiClient = {
      getWikiPage: jest.fn().mockRejectedValue(new Error('network error')),
      updateWikiPage: jest.fn(),
    };
    const result = await removeUserFromProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(false);
    expect(client.updateWikiPage).not.toHaveBeenCalled();
  });

  it('returns { success: false } when wiki write fails', async () => {
    const existing = buildBlock(['user1']);
    const client: AutoModWikiClient = {
      getWikiPage: jest.fn().mockResolvedValue({ content: existing }),
      updateWikiPage: jest.fn().mockRejectedValue(new Error('write error')),
    };
    const result = await removeUserFromProbation(client, 'testsub', 'user1');

    expect(result.success).toBe(false);
    expect((result as { success: false; reason: string }).reason).toBeTruthy();
  });
});
