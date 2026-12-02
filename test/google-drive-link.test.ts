import { describe, expect, it } from 'vitest';
import { driveImageLinkSchema, driveReceiptLinkSchema } from '../src/http/input-schemas.js';
import {
  buildDriveImageUrl,
  buildDriveThumbnailUrl,
  buildDriveViewUrl,
  isDriveFolderLink,
  parseDriveFileId,
  parseDriveFolderId,
} from '../src/lib/google-drive-link.js';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz';

describe('parseDriveFileId', () => {
  it.each([
    ['a share link', `https://drive.google.com/file/d/${ID}/view?usp=sharing`],
    ['an edit link', `https://drive.google.com/file/d/${ID}/edit`],
    ['a link from a second signed-in account', `https://drive.google.com/file/u/1/d/${ID}/view`],
    ['an open link', `https://drive.google.com/open?id=${ID}`],
    ['a download link', `https://drive.google.com/uc?export=view&id=${ID}`],
    ['a thumbnail link', `https://drive.google.com/thumbnail?id=${ID}&sz=w400`],
    ['an image link', `https://lh3.googleusercontent.com/d/${ID}`],
    ['a link with spaces around it', `  https://drive.google.com/file/d/${ID}/view  `],
  ])('finds the file in %s', (_name, link) => {
    expect(parseDriveFileId(link)).toBe(ID);
  });

  it.each([
    ['another site', `https://evil.example.com/file/d/${ID}/view`],
    ['a look-alike host', `https://drive.google.com.evil.example/file/d/${ID}/view`],
    ['plain http', `http://drive.google.com/file/d/${ID}/view`],
    ['a folder', `https://drive.google.com/drive/folders/${ID}`],
    ['an id that is too short', 'https://drive.google.com/file/d/abc/view'],
    ['an id with odd characters', 'https://drive.google.com/open?id=abc%20def%2Fghijklmn'],
    ['text that is not a link', 'my photo'],
    ['an empty string', ''],
  ])('refuses %s', (_name, link) => {
    expect(parseDriveFileId(link)).toBeNull();
  });
});

describe('isDriveFolderLink', () => {
  it('recognises folder links only', () => {
    expect(isDriveFolderLink(`https://drive.google.com/drive/folders/${ID}?usp=sharing`)).toBe(
      true,
    );
    expect(isDriveFolderLink(`https://drive.google.com/drive/u/1/folders/${ID}`)).toBe(true);
    expect(isDriveFolderLink(`https://drive.google.com/file/d/${ID}/view`)).toBe(false);
    expect(isDriveFolderLink('https://example.com/drive/folders/x')).toBe(false);
  });
});

describe('parseDriveFolderId', () => {
  it('reads the folder id from folder links only', () => {
    expect(parseDriveFolderId(`https://drive.google.com/drive/folders/${ID}?usp=sharing`)).toBe(ID);
    expect(parseDriveFolderId(`https://drive.google.com/drive/u/1/folders/${ID}`)).toBe(ID);
    expect(parseDriveFolderId(`https://drive.google.com/file/d/${ID}/view`)).toBeNull();
    expect(parseDriveFolderId(`https://evil.example/drive/folders/${ID}`)).toBeNull();
    expect(parseDriveFolderId("https://drive.google.com/drive/folders/abc'%20or%20'1")).toBeNull();
    expect(parseDriveFolderId('nope')).toBeNull();
  });
});

describe('addresses built from a file id', () => {
  it('uses fixed, recognisable forms', () => {
    expect(buildDriveImageUrl(ID)).toBe(`https://lh3.googleusercontent.com/d/${ID}`);
    expect(buildDriveViewUrl(ID)).toBe(`https://drive.google.com/file/d/${ID}/view`);
    expect(buildDriveThumbnailUrl(ID)).toBe(`https://drive.google.com/thumbnail?id=${ID}&sz=w400`);
  });

  it('can be read back, so a saved address round-trips', () => {
    expect(parseDriveFileId(buildDriveImageUrl(ID))).toBe(ID);
    expect(parseDriveFileId(buildDriveViewUrl(ID))).toBe(ID);
    expect(parseDriveFileId(buildDriveThumbnailUrl(ID))).toBe(ID);
  });
});

describe('Drive link fields on records', () => {
  it('saves a picture link in the form an <img> can show', () => {
    expect(
      driveImageLinkSchema.parse(`https://drive.google.com/file/d/${ID}/view?usp=sharing`),
    ).toBe(buildDriveImageUrl(ID));
  });

  it('saves a receipt link as the Drive viewer page', () => {
    expect(driveReceiptLinkSchema.parse(`https://drive.google.com/open?id=${ID}`)).toBe(
      buildDriveViewUrl(ID),
    );
  });

  it('treats blank or missing as no file', () => {
    expect(driveImageLinkSchema.parse(null)).toBeNull();
    expect(driveImageLinkSchema.parse('   ')).toBeNull();
    expect(driveReceiptLinkSchema.parse('')).toBeNull();
  });

  it('explains what to paste when the text is not a Drive file link', () => {
    const otherSite = driveImageLinkSchema.safeParse('https://evil.example.com/a.jpg');
    const folder = driveImageLinkSchema.safeParse(`https://drive.google.com/drive/folders/${ID}`);
    const receipt = driveReceiptLinkSchema.safeParse('nope');

    expect(otherSite.error?.issues[0]?.message).toBe(
      'Paste the Google Drive share link of the picture.',
    );
    expect(folder.error?.issues[0]?.message).toBe(
      'That is a folder link. Open the file itself, choose Share, and copy its link.',
    );
    expect(receipt.error?.issues[0]?.message).toBe(
      'Paste the Google Drive share link of the receipt.',
    );
  });
});
