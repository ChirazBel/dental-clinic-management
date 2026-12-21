/**
 * Common passwords of 12 characters or more (shorter ones already fail the length rule),
 * including French, English and Tunisian choices. Compared in lower case, with and without
 * spaces, dots, underscores and hyphens. Local data: no network lookup ever happens.
 *
 * This is a small curated list, not an exhaustive breach corpus; extend it as needed.
 */
const LIST = `
123456789012 1234567890123 12345678901234 123456789123 1234567891011 111111111111 000000000000
123123123123 112233445566 147258369147 987654321098 121212121212 123412341234 abcdefghijkl
qwertyuiop12 qwertyuiop123 qwerty123456 qwertyqwerty 1qaz2wsx3edc 1q2w3e4r5t6y q1w2e3r4t5y6
azertyuiop12 azertyuiop123 azerty123456 azertyazerty 1a2z3e4r5t6y a1z2e3r4t5y6 azertyuiopqs
password1234 password12345 password123456 passwordpassword password@123 mypassword123 passw0rd1234
motdepasse12 motdepasse123 motdepasse1234 monmotdepasse motdepassemotdepasse 123motdepasse
iloveyou1234 jetaime123456 jetaimejetaime bonjour123456 bonjourbonjour soleil123456 doudou123456
administrator administrateur administrateur1 admin1234567 adminadminadmin admin@123456 superadmin123
welcome12345 welcome123456 bienvenue123 bienvenue1234 changeme1234 letmein12345 secret123456
dentiste1234 dentiste12345 cabinetdentaire cabinet12345 clinique1234 clinique12345 dentalclinic
docteur12345 doctor123456 medecin12345 reception123 receptionist sante1234567
tunisie12345 tunisie123456 tunisia12345 tunis1234567 sfax12345678 sousse123456 bizerte12345
tunisie2024 tunisie2025 tunisie2026 tunisie20242024 espoir123456 esperance1919 clubafricain
football1234 football12345 barcelona123 realmadrid123 liverpool123 manchester123
`;

export const COMMON_PASSWORDS: ReadonlySet<string> = new Set(
  LIST.split(/\s+/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean),
);
