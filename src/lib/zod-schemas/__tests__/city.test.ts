import * as z from 'zod';
import {
  cityFormSchema,
  baseCityFormSchema,
  createCityFormDataSchema,
  updateCityFormDataSchema,
  CITY_DEFAULTS,
  newCityData,
} from '../city';

// Shared base data used across tests.
// All required fields are always provided — schemas do validation only,
// defaults live in CITY_DEFAULTS and are applied at the call site.
const validFrontendBase = {
  name: 'Αθήνα',
  name_en: 'Athens',
  name_municipality: 'Δήμος Αθηναίων',
  name_municipality_en: 'Municipality of Athens',
  timezone: 'Europe/Athens',
  authorityType: 'municipality' as const,
  status: 'pending' as const,
  supportsNotifications: false,
  consultationsEnabled: false,
  highlightCreationPermission: 'ADMINS_ONLY' as const,
  language: 'el' as const,
  realm: 'greece' as const,
};

const validFormDataBase = {
  name: 'Athens',
  name_en: 'Athens',
  name_municipality: 'Municipality of Athens',
  name_municipality_en: 'Municipality of Athens',
  timezone: 'Europe/Athens',
  authorityType: 'municipality',
  status: 'pending',
  supportsNotifications: 'true',
  consultationsEnabled: 'false',
  highlightCreationPermission: 'ADMINS_ONLY',
  language: 'el',
  realm: 'greece',
};

const createMockFile = (name = 'logo.png'): File => {
  return new File(['content'], name, { type: 'image/png' });
};

describe('cityFormSchema (Frontend)', () => {
  const validCityData = { id: 'athens', ...validFrontendBase };

  it('should validate correct city form data', () => {
    expect(() => cityFormSchema.parse(validCityData)).not.toThrow();
    const parsed = cityFormSchema.parse(validCityData);
    expect(parsed.id).toBe('athens');
    expect(parsed.name).toBe('Αθήνα');
  });

  it('accepts a Bosnian-language city in the Bosnia realm', () => {
    expect(cityFormSchema.parse({
      ...validCityData,
      id: 'sarajevo',
      name: 'Sarajevo',
      name_en: 'Sarajevo',
      name_municipality: 'Grad Sarajevo',
      name_municipality_en: 'City of Sarajevo',
      timezone: 'Europe/Sarajevo',
      language: 'bs',
      realm: 'bosnia',
    })).toMatchObject({ id: 'sarajevo', language: 'bs', realm: 'bosnia' });
  });

  it('should reject invalid city ID format (uppercase)', () => {
    expect(() => cityFormSchema.parse({
      ...validCityData,
      id: 'INVALID_ID_WITH_UPPERCASE',
    })).toThrow();
  });

  it('should reject invalid city ID format (spaces)', () => {
    expect(() => cityFormSchema.parse({
      ...validCityData,
      id: 'invalid id with spaces',
    })).toThrow();
  });

  it('should reject city ID shorter than 2 characters', () => {
    expect(() => cityFormSchema.parse({
      ...validCityData,
      id: 'a',
    })).toThrow();
  });

  it('should reject name shorter than 2 characters', () => {
    expect(() => cityFormSchema.parse({
      ...validCityData,
      name: 'A',
    })).toThrow();
  });

  it('should reject name_en shorter than 2 characters', () => {
    expect(() => cityFormSchema.parse({
      ...validCityData,
      name_en: 'A',
    })).toThrow();
  });

  it('should allow optional logoImage File', () => {
    const parsed = cityFormSchema.parse({
      ...validCityData,
      logoImage: new File(['content'], 'logo.png', { type: 'image/png' }),
    });
    expect(parsed.logoImage).toBeInstanceOf(File);
  });

  it('should allow logoImage to be undefined', () => {
    const parsed = cityFormSchema.parse(validCityData);
    expect(parsed.logoImage).toBeUndefined();
  });
});

describe('createCityFormDataSchema (Backend POST)', () => {
  const validCreateData = {
    id: 'athens',
    ...validFormDataBase,
    logoImage: createMockFile(),
  };

  it('should transform string booleans to actual booleans', () => {
    const parsed = createCityFormDataSchema.parse(validCreateData);
    expect(parsed.supportsNotifications).toBe(true);
    expect(parsed.consultationsEnabled).toBe(false);
  });

  it('should require all fields (no schema defaults)', () => {
    // Schemas do validation only — missing required fields must fail.
    // Defaults are applied at the call site via CITY_DEFAULTS.
    const incomplete = {
      id: 'athens',
      name: 'Athens',
      name_en: 'Athens',
      name_municipality: 'Municipality',
      name_municipality_en: 'Municipality',
      timezone: 'Europe/Athens',
      logoImage: createMockFile(),
      // missing: authorityType, status, supportsNotifications, etc.
    };
    expect(() => createCityFormDataSchema.parse(incomplete)).toThrow();
  });

  it('should require logoImage File', () => {
    const { logoImage, ...noLogo } = validCreateData;
    expect(() => createCityFormDataSchema.parse(noLogo)).toThrow();
  });

  it('should validate logoImage is a File instance', () => {
    expect(() => createCityFormDataSchema.parse({
      ...validCreateData,
      logoImage: 'not-a-file',
    })).toThrow();
  });

  it('should validate logoImage is a File instance (null)', () => {
    expect(() => createCityFormDataSchema.parse({
      ...validCreateData,
      logoImage: null,
    })).toThrow();
  });

  it('should validate required fields', () => {
    const { name, ...missingName } = validCreateData;
    expect(() => createCityFormDataSchema.parse(missingName)).toThrow();
  });

  // Every page of the city formats its dates in this zone, and Intl throws on
  // a name that it does not know.
  it('should reject a time zone that Intl does not know', () => {
    expect(() => createCityFormDataSchema.parse({ ...validCreateData, timezone: 'Athens' })).toThrow(/IANA/);
    expect(() => createCityFormDataSchema.parse({ ...validCreateData, timezone: 'Europe/Paris' })).not.toThrow();
  });
});

describe('updateCityFormDataSchema (Backend PUT)', () => {
  it('should allow all fields to be optional', () => {
    expect(() => updateCityFormDataSchema.parse({})).not.toThrow();
  });

  it('should validate provided fields', () => {
    expect(() => updateCityFormDataSchema.parse({ name: 'A' })).toThrow();
  });

  it('should accept valid partial data', () => {
    const parsed = updateCityFormDataSchema.parse({
      name: 'Athens',
      supportsNotifications: 'true',
    });
    expect(parsed.name).toBe('Athens');
    expect(parsed.supportsNotifications).toBe(true);
  });

  it('should leave unprovided fields as undefined (not filled with defaults)', () => {
    // This is the key invariant: partial updates must not silently
    // overwrite DB values with defaults for fields that weren't sent.
    const parsed = updateCityFormDataSchema.parse({ name: 'Athens' });
    expect(parsed.supportsNotifications).toBeUndefined();
    expect(parsed.consultationsEnabled).toBeUndefined();
    expect(parsed.highlightCreationPermission).toBeUndefined();
    expect(parsed.status).toBeUndefined();
  });

  // The kind is set when the city is created (#993). The form sends it with
  // each save; an update drops it.
  it('has no kind of the authority', () => {
    const parsed = updateCityFormDataSchema.parse({ name: 'Athens', authorityType: 'region' });
    expect(parsed).not.toHaveProperty('authorityType');
  });

  it('should handle nullable logoImage', () => {
    const parsed = updateCityFormDataSchema.parse({ logoImage: null });
    expect(parsed.logoImage).toBeNull();
  });

  it('should handle optional logoImage File', () => {
    const parsed = updateCityFormDataSchema.parse({ logoImage: createMockFile() });
    expect(parsed.logoImage).toBeInstanceOf(File);
  });

  it('should transform string booleans to actual booleans', () => {
    const parsed = updateCityFormDataSchema.parse({
      supportsNotifications: 'true',
      consultationsEnabled: 'false',
    });
    expect(parsed.supportsNotifications).toBe(true);
    expect(parsed.consultationsEnabled).toBe(false);
  });

  it('should handle optional status for superadmin', () => {
    const parsed = updateCityFormDataSchema.parse({ status: 'demo' });
    expect(parsed.status).toBe('demo');
  });
});

describe('Enum validation', () => {
  describe('authorityType', () => {
    it('should accept valid authorityType values', () => {
      ['municipality', 'region'].forEach(authorityType => {
        expect(() => baseCityFormSchema.parse({
          ...validFrontendBase,
          authorityType,
        })).not.toThrow();
      });
    });

    it('should reject invalid authorityType', () => {
      expect(() => baseCityFormSchema.parse({
        ...validFrontendBase,
        authorityType: 'invalid',
      })).toThrow();
    });
  });

  describe('status', () => {
    it('should accept valid status values', () => {
      ['pending', 'demo', 'supported'].forEach(status => {
        expect(() => baseCityFormSchema.parse({
          ...validFrontendBase,
          status,
        })).not.toThrow();
      });
    });

    it('should reject invalid status', () => {
      expect(() => baseCityFormSchema.parse({
        ...validFrontendBase,
        status: 'invalid',
      })).toThrow();
    });
  });


  describe('highlightCreationPermission', () => {
    it('should accept valid highlightCreationPermission values', () => {
      ['ADMINS_ONLY', 'EVERYONE'].forEach(permission => {
        expect(() => baseCityFormSchema.parse({
          ...validFrontendBase,
          highlightCreationPermission: permission,
        })).not.toThrow();
      });
    });

    it('should reject invalid highlightCreationPermission', () => {
      expect(() => baseCityFormSchema.parse({
        ...validFrontendBase,
        highlightCreationPermission: 'invalid',
      })).toThrow();
    });
  });
});

describe('baseCityFormSchema', () => {
  it('should validate all required fields', () => {
    expect(() => baseCityFormSchema.parse(validFrontendBase)).not.toThrow();
  });

  it('should reject missing required fields', () => {
    expect(() => baseCityFormSchema.parse({ name: 'Athens' })).toThrow();
  });
});

describe('Integration: FormData with Schemas', () => {
  it('should handle complete FormData flow for city creation', () => {
    const parsed = createCityFormDataSchema.parse({
      id: 'athens',
      ...validFormDataBase,
      logoImage: createMockFile(),
    });

    expect(parsed.id).toBe('athens');
    expect(parsed.supportsNotifications).toBe(true);
    expect(parsed.consultationsEnabled).toBe(false);
    expect(parsed.logoImage).toBeInstanceOf(File);
  });

  it('should handle partial FormData flow for city update', () => {
    const parsed = updateCityFormDataSchema.parse({
      name: 'Updated Athens',
      supportsNotifications: 'false',
    });

    expect(parsed.name).toBe('Updated Athens');
    expect(parsed.supportsNotifications).toBe(false);
    expect(parsed.timezone).toBeUndefined();
    expect(parsed.logoImage).toBeUndefined();
  });
});

describe('Edge cases: Boolean string transforms', () => {
  it('should reject an empty string for a required boolean field', () => {
    expect(createCityFormDataSchema.safeParse({
      id: 'athens',
      ...validFormDataBase,
      supportsNotifications: '',
      consultationsEnabled: 'false',
      logoImage: createMockFile(),
    }).success).toBe(false);
  });

  it('should read the stringbool lists and reject any other string', () => {
    const parsed = createCityFormDataSchema.parse({
      id: 'athens',
      ...validFormDataBase,
      supportsNotifications: '1',
      consultationsEnabled: 'no',
      logoImage: createMockFile(),
    });
    expect(parsed.supportsNotifications).toBe(true);
    expect(parsed.consultationsEnabled).toBe(false);
    expect(createCityFormDataSchema.safeParse({
      id: 'athens',
      ...validFormDataBase,
      supportsNotifications: 'maybe',
      consultationsEnabled: 'false',
      logoImage: createMockFile(),
    }).success).toBe(false);
  });
});

describe('Validation errors', () => {
  it('should reject invalid city ID format', () => {
    expect(() => cityFormSchema.parse({
      ...validFrontendBase,
      id: 'INVALID',
    })).toThrow(z.ZodError);
  });

  it('should reject missing required logoImage in create schema', () => {
    expect(() => createCityFormDataSchema.parse({
      id: 'athens',
      ...validFormDataBase,
      // missing logoImage
    })).toThrow(z.ZodError);
  });
});

describe('File edge cases', () => {
  it('should handle empty File (0 bytes)', () => {
    const parsed = createCityFormDataSchema.parse({
      id: 'athens',
      ...validFormDataBase,
      logoImage: new File([], 'empty.png', { type: 'image/png' }),
    });
    expect(parsed.logoImage).toBeInstanceOf(File);
    expect(parsed.logoImage.size).toBe(0);
  });

  // The route refused it before too, after the parse: '' is not a logo type.
  it('should reject a File without explicit type', () => {
    expect(createCityFormDataSchema.safeParse({
      id: 'athens',
      ...validFormDataBase,
      logoImage: new File(['content'], 'logo.png'),
    }).success).toBe(false);
  });
});

describe('CITY_DEFAULTS alignment', () => {
  it('should match expected Prisma defaults', () => {
    // Guard: if someone adds a new default, this test reminds them
    // to apply it in forms, routes, and seed — not in the schema.
    expect(CITY_DEFAULTS).toEqual({
      status: 'pending',
      authorityType: 'municipality',
      supportsNotifications: false,
      consultationsEnabled: false,
      highlightCreationPermission: 'ADMINS_ONLY',
      language: 'el',
      realm: 'greece',
    });
  });
});

describe('European meeting language acceptance', () => {
  it.each('en cy ga da no is et lv lt cs sk hu sl hr ro bg mk mt lb uk ru tr sq eu'.split(' '))('accepts the meeting language %s independently of the UI locale', language => {
    expect(baseCityFormSchema.parse({ ...validFrontendBase, language }).language).toBe(language);
  });
});

describe('regionId', () => {
  it('reads the blank value of the form as no region, and trims an id', () => {
    expect(updateCityFormDataSchema.parse({ regionId: '' }).regionId).toBeNull();
    expect(updateCityFormDataSchema.parse({ regionId: ' thessaly ' }).regionId).toBe('thessaly');
  });

  it('stays absent when the form sends no region, so the save leaves the link alone', () => {
    expect(updateCityFormDataSchema.parse({ name: 'Λάρισα' })).not.toHaveProperty('regionId');
  });
});

describe('diavgeiaUid', () => {
  it('accepts the digits of a Diavgeia organization, without the spaces around them', () => {
    expect(updateCityFormDataSchema.parse({ diavgeiaUid: ' 6314 ' }).diavgeiaUid).toBe('6314');
  });

  it('reads an empty field as no uid', () => {
    expect(updateCityFormDataSchema.parse({ diavgeiaUid: '' }).diavgeiaUid).toBeNull();
    expect(updateCityFormDataSchema.parse({ diavgeiaUid: '   ' }).diavgeiaUid).toBeNull();
    expect(baseCityFormSchema.parse({ ...validFrontendBase, diavgeiaUid: '' }).diavgeiaUid).toBe('');
  });

  it.each(['ΔΗΜΟΣ ΧΑΛΑΝΔΡΙΟΥ', '6314a', '63 14', 'https://diavgeia.gov.gr/f/chalandri'])('refuses %j', diavgeiaUid => {
    const result = updateCityFormDataSchema.safeParse({ diavgeiaUid });
    expect(result.error?.issues).toEqual([expect.objectContaining({ path: ['diavgeiaUid'], message: 'The Diavgeia UID must contain digits only.' })]);
    expect(baseCityFormSchema.safeParse({ ...validFrontendBase, diavgeiaUid }).success).toBe(false);
  });
});

describe('newCityData', () => {
  const required = { id: 'trikala', name: 'Τρίκαλα', name_en: 'Trikala', name_municipality: 'Δήμος Τρικκαίων', name_municipality_en: 'Municipality of Trikala', timezone: 'Europe/Athens' };

  it('fills every field that the caller does not name', () => {
    expect(newCityData(required)).toEqual({
      ...required, ...CITY_DEFAULTS, logoImage: null, wikipediaId: null, diavgeiaUid: null, regionId: null, population: null,
    });
  });

  it('keeps a default for a field that the caller leaves undefined', () => {
    expect(newCityData({ ...required, status: undefined, diavgeiaUid: undefined, realm: 'cyprus' }))
      .toMatchObject({ status: 'pending', diavgeiaUid: null, realm: 'cyprus' });
  });

  it('keeps a null that the caller gives', () => {
    expect(newCityData({ ...required, logoImage: null, diavgeiaUid: null })).toMatchObject({ logoImage: null, diavgeiaUid: null });
  });

  // Both callers spread a parsed request into it, and prisma.city.create
  // refuses a key that is not a column with "Unknown argument".
  it('leaves out a key of the input that is not a column of the city', () => {
    const parsedRequest = { ...required, geometry: '{"type":"Polygon"}', removeLogoImage: false };
    expect(newCityData(parsedRequest)).toEqual(newCityData(required));
  });
});
