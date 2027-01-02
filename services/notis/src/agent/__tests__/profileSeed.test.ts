import { seedProfileFromPreferences } from "../profileSeed";

describe("seedProfileFromPreferences", () => {
  test("no preferences", () => {
    expect(seedProfileFromPreferences([])).toBe("Δεν έχει δηλώσει προτιμήσεις ενημερώσεων.");
  });

  test("city with topics and locations", () => {
    const profile = seedProfileFromPreferences([
      {
        cityId: "athens",
        cityName: "Αθήνα",
        topics: ["Πολεοδομία", "Συγκοινωνίες"],
        locations: ["Πετράλωνα"],
      },
    ]);
    expect(profile).toBe(
      "Έχει ενεργοποιήσει ενημερώσεις για Αθήνα. " +
        "Θέματα που έχει επιλέξει: Πολεοδομία, Συγκοινωνίες. " +
        "Περιοχές που τον αφορούν: Πετράλωνα.",
    );
  });

  test("a followed body is named (#829)", () => {
    const profile = seedProfileFromPreferences([
      { cityId: "chania", cityName: "Χανιά", topics: [], locations: [], bodies: ["Δημοτικό Συμβούλιο Νέων"] },
    ]);
    expect(profile).toContain("Παρακολουθεί ονομαστικά: Δημοτικό Συμβούλιο Νέων.");
  });

  test("city without topics or locations says so explicitly", () => {
    const profile = seedProfileFromPreferences([
      { cityId: "patras", cityName: "Πάτρα", topics: [], locations: [] },
    ]);
    expect(profile).toContain("Δεν περιόρισε θέματα: όλα τα θέματα του δήμου τον αφορούν.");
    expect(profile).toContain("Χωρίς συγκεκριμένες περιοχές.");
  });

  test("a region is not called a municipality (#994)", () => {
    const profile = seedProfileFromPreferences([
      { cityId: "attica", cityName: "Περιφέρεια Αττικής", authorityType: "region", topics: [], locations: [] },
    ]);
    expect(profile).toContain("όλα τα θέματα της περιφέρειας τον αφορούν.");
    expect(profile).not.toContain("δήμου");
  });

  test("multiple cities produce one line each", () => {
    const profile = seedProfileFromPreferences([
      { cityId: "a", cityName: "Αθήνα", topics: ["Πολεοδομία"], locations: [] },
      { cityId: "p", cityName: "Πάτρα", topics: [], locations: ["Ρίο"] },
    ]);
    expect(profile.split("\n")).toHaveLength(2);
  });
});
