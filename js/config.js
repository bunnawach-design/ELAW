/**
 * ELaw Configuration File
 * ตั้งค่าระบบฐานข้อมูล Supabase, Google OAuth และลิงก์ Gemini Gems
 * (สามารถแก้ไขในไฟล์นี้โดยตรง หรือตั้งค่าผ่านหน้า "ตั้งค่า" ของครูผู้สอนได้ทันที)
 *
 * หมายเหตุด้านความปลอดภัย:
 * - ใช้เฉพาะ Supabase Publishable/Anon Key (ห้ามใส่ service_role key ในไฟล์ฝั่ง Client)
 * - ควบคุมสิทธิ์การเข้าถึงข้อมูลจริงด้วย Row Level Security (RLS) ใน supabase_schema.sql
 */

function isValidHttpsUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
        const parsed = new URL(url.trim());
        return parsed.protocol === 'https:';
    } catch (e) {
        return false;
    }
}

const savedSupabaseUrl = localStorage.getItem('ELAW_SUPABASE_URL');
const savedSupabaseKey = localStorage.getItem('ELAW_SUPABASE_ANON_KEY');
const savedGeminiUrl = localStorage.getItem('ELAW_GEMINI_GEMS_URL');

const DEFAULT_SUPABASE_URL = 'https://gpsgeldiehjkofwsspwy.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_ichhpBEqc8OlMPcDK6ahLA_vwog5ozc';

const DEFAULT_ELAW_CONFIG = {
    // 1. ตั้งค่า Supabase (นำมาจาก Supabase Dashboard -> Project Settings -> API)
    SUPABASE_URL: (isValidHttpsUrl(savedSupabaseUrl) && !savedSupabaseUrl.includes('your-project-id'))
        ? savedSupabaseUrl.trim()
        : DEFAULT_SUPABASE_URL,
    SUPABASE_ANON_KEY: (savedSupabaseKey && !savedSupabaseKey.includes('your-supabase-anon-key'))
        ? savedSupabaseKey.trim()
        : DEFAULT_SUPABASE_ANON_KEY,

    // 2. ตั้งค่าลิงก์ Gemini Gems (ผู้ช่วย AI ประจำรายวิชาสำหรับโครงงาน PBL 5 ขั้นตอน)
    GEMINI_GEMS_URL: isValidHttpsUrl(savedGeminiUrl) ? savedGeminiUrl.trim() : 'https://gemini.google.com/gem/create',

    // 3. ข้อมูลรายวิชาและงานวิจัยในชั้นเรียน (อ้างอิงตามโครงร่างวิจัย)
    COURSE_INFO: {
        code: '21910-1005',
        name: 'วิชากฎหมายธุรกรรมทางอิเล็กทรอนิกส์',
        title: 'การกระทำความผิดเกี่ยวกับคอมพิวเตอร์และกฎหมายธุรกรรมทางอิเล็กทรอนิกส์',
        targetGroup: 'นักเรียนระดับประกาศนียบัตรวิชาชีพ (ปวช. 2) สาขาวิชาเทคโนโลยีสารสนเทศ',
        institution: 'วิทยาลัยอาชีวศึกษาสุราษฎร์ธานี',
        researcher: 'บรรณวัชร บำรุง',
        university: 'ภาควิชาคอมพิวเตอร์ศึกษา คณะครุศาสตร์อุตสาหกรรม มจพ.',
        semester: 'ภาคเรียนที่ 2 ปีการศึกษา 2569',
        sampleSize: 26
    },

    // 4. รายชื่ออีเมลครูผู้สอน/ผู้วิจัยที่ได้รับอนุญาต (ต้องตรงกับ RLS ใน Supabase)
    TEACHER_EMAILS: [
        'bunnawach01@gmail.com',
        'bannawatch@gmail.com',
        'teacher@elaw.ac.th',
        'admin@elaw.ac.th'
    ]
};

window.ELAW_CONFIG = DEFAULT_ELAW_CONFIG;

window.saveElawConfig = function(supabaseUrl, supabaseAnonKey, geminiGemsUrl) {
    if (supabaseUrl !== undefined) {
        const cleanUrl = supabaseUrl.trim();
        if (cleanUrl && !isValidHttpsUrl(cleanUrl)) {
            throw new Error('Supabase Project URL ต้องขึ้นต้นด้วย https:// เท่านั้น');
        }
        localStorage.setItem('ELAW_SUPABASE_URL', cleanUrl);
        window.ELAW_CONFIG.SUPABASE_URL = cleanUrl || DEFAULT_SUPABASE_URL;
    }
    if (supabaseAnonKey !== undefined) {
        const cleanKey = supabaseAnonKey.trim();
        localStorage.setItem('ELAW_SUPABASE_ANON_KEY', cleanKey);
        window.ELAW_CONFIG.SUPABASE_ANON_KEY = cleanKey || DEFAULT_SUPABASE_ANON_KEY;
    }
    if (geminiGemsUrl !== undefined) {
        const cleanGems = geminiGemsUrl.trim();
        if (cleanGems && !isValidHttpsUrl(cleanGems)) {
            throw new Error('ลิงก์ Gemini Gems ต้องขึ้นต้นด้วย https:// เท่านั้น');
        }
        localStorage.setItem('ELAW_GEMINI_GEMS_URL', cleanGems);
        window.ELAW_CONFIG.GEMINI_GEMS_URL = cleanGems || 'https://gemini.google.com/gem/create';
    }
};
