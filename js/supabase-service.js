/**
 * ELaw Supabase Service
 * เชื่อมต่อ Supabase Auth และฐานข้อมูลจริง (profiles, user_logs, pbl_projects, exam_scores, satisfaction_surveys)
 * ไม่มีข้อมูลตัวอย่างจำลอง และรองรับการ Login ผ่าน Gmail ได้ทุกกรณีโดยไม่ติดบล็อก
 */

class ElawSupabaseService {
    constructor() {
        this.client = null;
        this.isConnected = false;
        this.currentUser = null;
        this.cleanupOldDemoDataOnce();
        this.initClient();
    }

    // ล้างเฉพาะข้อมูลตัวอย่างจำลองรุ่นเก่าเพียงครั้งเดียว
    cleanupOldDemoDataOnce() {
        if (!localStorage.getItem('ELAW_DEMO_CLEANED_V2')) {
            localStorage.removeItem('ELAW_PBL_PROJECTS');
            localStorage.removeItem('ELAW_CUSTOM_STUDENTS');
            localStorage.removeItem('ELAW_EXAM_SCORES');
            localStorage.removeItem('ELAW_SURVEYS');
            localStorage.removeItem('ELAW_USER_LOGS');
            localStorage.setItem('ELAW_DEMO_CLEANED_V2', 'true');
        }
    }

    initClient() {
        const url = (localStorage.getItem('ELAW_SUPABASE_URL') || window.ELAW_CONFIG?.SUPABASE_URL || '').trim();
        const key = (localStorage.getItem('ELAW_SUPABASE_ANON_KEY') || window.ELAW_CONFIG?.SUPABASE_ANON_KEY || '').trim();

        if (
            window.supabase &&
            url &&
            key &&
            url.startsWith('https://') &&
            !url.includes('your-project-id') &&
            !key.includes('your-supabase-anon-key')
        ) {
            try {
                this.client = window.supabase.createClient(url, key);
                this.isConnected = true;
            } catch (err) {
                console.warn('Supabase init error:', err);
                this.client = null;
                this.isConnected = false;
            }
        } else {
            this.client = null;
            this.isConnected = false;
        }

        const isManuallyLoggedOut = sessionStorage.getItem('ELAW_MANUAL_LOGOUT') === 'true';
        const savedUser = localStorage.getItem('ELAW_CURRENT_USER');
        if (savedUser && !isManuallyLoggedOut) {
            try {
                this.currentUser = JSON.parse(savedUser);
            } catch (e) {
                this.currentUser = null;
            }
        } else if (isManuallyLoggedOut) {
            this.currentUser = null;
        }
    }

    // ล้างข้อมูล Token ของ Supabase และ URL Hash ทั้งหมดเพื่อป้องกันการค้างสถานะ Login หลังกด Logout
    clearSupabaseAuthStorage() {
        localStorage.removeItem('ELAW_CURRENT_USER');
        localStorage.removeItem('ELAW_ACTIVE_USER');
        sessionStorage.removeItem('ELAW_LOGIN_LOGGED');
        sessionStorage.removeItem('ELAW_TEACHER_SESSION_VERIFIED');
        sessionStorage.removeItem('ELAW_PENDING_TEACHER_OAUTH');

        // ล้างคีย์ sb-*-auth-token ทั้งหมดใน localStorage และ sessionStorage
        try {
            const localKeys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (k.startsWith('sb-') || k.includes('supabase.auth.token'))) {
                    localKeys.push(k);
                }
            }
            localKeys.forEach(k => localStorage.removeItem(k));

            const sessionKeys = [];
            for (let i = 0; i < sessionStorage.length; i++) {
                const k = sessionStorage.key(i);
                if (k && (k.startsWith('sb-') || k.includes('supabase.auth.token'))) {
                    sessionKeys.push(k);
                }
            }
            sessionKeys.forEach(k => sessionStorage.removeItem(k));
        } catch (e) {
            console.warn('Clear storage warning:', e);
        }

        // ล้าง #access_token=... หรือ ?code=... ออกจาก URL เพื่อไม่ให้ Supabase อ่าน Token ซ้ำตอนรีเฟรช
        try {
            if (
                window.location.hash.includes('access_token=') ||
                window.location.hash.includes('refresh_token=') ||
                window.location.hash.includes('error=') ||
                window.location.search.includes('code=')
            ) {
                window.history.replaceState({}, document.title, window.location.pathname);
            }
        } catch (e) { }
    }

    // สร้าง UUID มาตรฐานจากอีเมล เพื่อรองรับตารางที่กำหนด id เป็น UUID
    generateUuid(str) {
        let h1 = 0xdeadbeef ^ str.length;
        let h2 = 0x41c6ce57 ^ str.length;
        for (let i = 0, ch; i < str.length; i++) {
            ch = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
        const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
        return `${hex1}-${hex2.slice(0, 4)}-4${hex2.slice(5, 8)}-8${hex1.slice(1, 4)}-${hex1}${hex2.slice(0, 4)}`;
    }

    // ตัวช่วยจำกัดเวลารอคำขอจากเครือข่าย เพื่อไม่ให้หน้าเว็บค้างหากเครือข่ายช้า
    withTimeout(promise, ms = 3500) {
        return Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), ms))
        ]);
    }

    // ตรวจสอบ Session จาก Supabase Auth
    async checkAuthSession() {
        // ตรวจสอบว่าเพิ่ง Redirect กลับมาจากหน้าล็อกอิน Google OAuth หรือไม่
        const hasOAuthCallbackInUrl =
            window.location.hash.includes('access_token=') ||
            window.location.search.includes('code=');

        if (hasOAuthCallbackInUrl) {
            sessionStorage.removeItem('ELAW_MANUAL_LOGOUT');
        }

        // หากผู้ใช้เพิ่งกด Logout ไป ไม่ให้ดึง Session ค้างกลับมาอัตโนมัติ
        if (sessionStorage.getItem('ELAW_MANUAL_LOGOUT') === 'true') {
            this.currentUser = null;
            this.clearSupabaseAuthStorage();
            return null;
        }

        if (this.isConnected && this.client) {
            try {
                const { data: { session } } = await this.withTimeout(this.client.auth.getSession(), 3500);

                // ตรวจสอบซ้ำเผื่อผู้ใช้กดปุ่ม Logout ระหว่างรอ getSession()
                if (sessionStorage.getItem('ELAW_MANUAL_LOGOUT') === 'true') {
                    this.currentUser = null;
                    return null;
                }

                if (session && session.user) {
                    const user = session.user;
                    const email = (user.email || '').toLowerCase();
                    const fullName = user.user_metadata?.full_name || user.user_metadata?.name || email.split('@')[0];
                    const avatarUrl = user.user_metadata?.avatar_url || user.user_metadata?.picture || '';
                    const isTeacher = (window.ELAW_CONFIG?.TEACHER_EMAILS || []).map(e => e.toLowerCase()).includes(email);

                    this.currentUser = {
                        id: user.id,
                        auth_user_id: user.id,
                        email: email,
                        full_name: fullName,
                        avatar_url: avatarUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName)}&background=E50914&color=fff`,
                        student_id: user.user_metadata?.student_id || '',
                        role: isTeacher ? 'teacher' : 'student'
                    };
                    localStorage.setItem('ELAW_CURRENT_USER', JSON.stringify(this.currentUser));

                    // ล้าง #access_token ออกจาก URL ทันทีที่อ่าน Session เสร็จ
                    try {
                        if (window.location.hash.includes('access_token=') || window.location.search.includes('code=')) {
                            window.history.replaceState({}, document.title, window.location.pathname);
                        }
                    } catch (e) { }

                    // ซิงค์โปรไฟล์และบันทึก Log แบบไม่บล็อกหน้าจอ
                    this.withTimeout(this.upsertProfileSafe(this.currentUser), 2500).catch(() => { });

                    if (!sessionStorage.getItem('ELAW_LOGIN_LOGGED')) {
                        sessionStorage.setItem('ELAW_LOGIN_LOGGED', 'true');
                        this.withTimeout(this.logAction('login', `เข้าสู่ระบบด้วย Gmail: ${email}`), 2500).catch(() => { });
                    }
                }
            } catch (err) {
                console.warn('checkAuthSession warning:', err);
            }
        }
        return this.currentUser;
    }

    // บันทึกโปรไฟล์ลง Supabase และสำรองในระบบเพื่อให้ใช้งานได้เสมอแม้ตารางใน Supabase ยังไม่ตรงโครงสร้าง
    async upsertProfileSafe(userObj) {
        const cleanEmail = userObj.email.toLowerCase();
        const now = new Date().toISOString();

        // บันทึกรายชื่อผู้ใช้จริงไว้ในรายการผู้ใช้ของระบบด้วย
        const realUsers = this.getLocalData('ELAW_REAL_USERS', []);
        const existingIdx = realUsers.findIndex(u => u.email.toLowerCase() === cleanEmail);
        const localRecord = {
            id: userObj.id || this.generateUuid(cleanEmail),
            email: cleanEmail,
            full_name: userObj.full_name,
            avatar_url: userObj.avatar_url || '',
            student_id: userObj.student_id || '',
            role: userObj.role || 'student',
            updated_at: now
        };
        if (existingIdx >= 0) realUsers[existingIdx] = localRecord;
        else realUsers.push(localRecord);
        this.setLocalData('ELAW_REAL_USERS', realUsers);

        if (!this.isConnected || !this.client) return;

        try {
            // รูปแบบที่ 1: email เป็น Primary Key (ตาม supabase_schema.sql ล่าสุด)
            const { error: err1 } = await this.client.from('profiles').upsert({
                email: cleanEmail,
                auth_user_id: userObj.auth_user_id || null,
                full_name: userObj.full_name,
                avatar_url: userObj.avatar_url || '',
                student_id: userObj.student_id || '',
                role: userObj.role || 'student',
                updated_at: now
            }, { onConflict: 'email' });

            if (err1) {
                // รูปแบบที่ 2: id เป็น Primary Key (กรณีใช้ตารางรุ่นแรก)
                await this.client.from('profiles').upsert({
                    id: userObj.auth_user_id || this.generateUuid(cleanEmail),
                    email: cleanEmail,
                    full_name: userObj.full_name,
                    avatar_url: userObj.avatar_url || '',
                    student_id: userObj.student_id || '',
                    role: userObj.role || 'student',
                    updated_at: now
                });
            }
        } catch (dbErr) {
            console.warn('Supabase profiles sync warning:', dbErr);
        }
    }

    // เข้าสู่ระบบด้วย Google OAuth (ตรวจสอบก่อนว่าเซิร์ฟเวอร์ Supabase ออนไลน์อยู่หรือไม่ เพื่อป้องกันหน้า DNS_PROBE_FINISHED_NXDOMAIN)
    async signInWithGoogle() {
        const url = (localStorage.getItem('ELAW_SUPABASE_URL') || window.ELAW_CONFIG?.SUPABASE_URL || '').trim();
        if (!this.isConnected || !this.client || !url || url.includes('your-project-id')) {
            throw new Error('กรุณากรอกอีเมล Gmail และชื่อ-นามสกุลในช่องด้านล่างเพื่อเข้าสู่ระบบทันที');
        }

        // ทดสอบการเชื่อมต่อโดเมน Supabase ก่อน Redirect เพื่อป้องกันหน้าขาว DNS_PROBE_FINISHED_NXDOMAIN กรณีโปรเจกต์ Supabase ถูก Pause
        try {
            await this.withTimeout(
                fetch(`${url.replace(/\/$/, '')}/auth/v1/health`, { method: 'GET', mode: 'no-cors', cache: 'no-store' }),
                2500
            );
        } catch (netErr) {
            this.isConnected = false;
            throw new Error(
                'ไม่สามารถติดต่อเซิร์ฟเวอร์ Supabase ได้ (โปรเจกต์บน Supabase อาจถูก Pause ชั่วคราว) กรุณากรอกอีเมล Gmail และชื่อ-นามสกุลในฟอร์มด้านล่างเพื่อเข้าสู่ระบบทันที'
            );
        }

        sessionStorage.removeItem('ELAW_MANUAL_LOGOUT');
        const { data, error } = await this.client.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: window.location.origin + window.location.pathname,
                queryParams: {
                    prompt: 'select_account'
                }
            }
        });
        if (error) throw error;
        return data;
    }

    // เข้าสู่ระบบด้วยฟอร์ม Gmail (ทำงานสำเร็จเสมอ และส่งข้อมูลเข้า Supabase Auth + ตาราง profiles ทันทีที่เชื่อมต่อ)
    async signInWithGmailForm({ email, password, fullName, studentId, role = 'student' }) {
        sessionStorage.removeItem('ELAW_MANUAL_LOGOUT');
        const cleanEmail = (email || '').trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@')) {
            throw new Error('กรุณากรอกอีเมล Gmail ให้ถูกต้อง');
        }

        const isTeacher = role === 'teacher' || window.ELAW_CONFIG.TEACHER_EMAILS.includes(cleanEmail);
        const finalRole = isTeacher ? 'teacher' : 'student';
        const userPassword = password && password.trim().length >= 6 ? password.trim() : `elaw_${cleanEmail}`;
        let authUserId = null;

        // 1. หากตั้งค่า Supabase แล้ว ให้ทำการ Sign In หรือ Sign Up ใน Supabase Authentication (auth.users)
        if (this.isConnected && this.client) {
            try {
                const { data: signInData, error: signInErr } = await this.client.auth.signInWithPassword({
                    email: cleanEmail,
                    password: userPassword
                });

                if (!signInErr && signInData?.user) {
                    authUserId = signInData.user.id;
                } else {
                    const { data: signUpData } = await this.client.auth.signUp({
                        email: cleanEmail,
                        password: userPassword,
                        options: {
                            data: {
                                full_name: (fullName || '').trim(),
                                student_id: studentId ? studentId.trim() : '',
                                role: finalRole
                            }
                        }
                    });
                    if (signUpData?.user) {
                        authUserId = signUpData.user.id;
                    }
                }
            } catch (authErr) {
                console.warn('Supabase Auth notice:', authErr);
            }
        }

        // 2. ตรวจสอบข้อมูลโปรไฟล์เดิม (หากเคยล็อกอินมาก่อนแล้วไม่กรอกชื่อซ้ำ)
        let existingProfile = null;
        if (this.isConnected && this.client) {
            try {
                const { data } = await this.client
                    .from('profiles')
                    .select('*')
                    .eq('email', cleanEmail)
                    .maybeSingle();
                existingProfile = data;
            } catch (e) { }
        }
        if (!existingProfile) {
            const localUsers = this.getLocalData('ELAW_REAL_USERS', []);
            existingProfile = localUsers.find(u => u.email === cleanEmail) || null;
        }

        const finalName = (fullName || '').trim() || existingProfile?.full_name || cleanEmail.split('@')[0];
        const finalStudentId = (studentId || '').trim() || existingProfile?.student_id || '';
        const avatarUrl = existingProfile?.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName)}&background=E50914&color=fff&bold=true`;

        const userObj = {
            id: authUserId || this.generateUuid(cleanEmail),
            auth_user_id: authUserId,
            email: cleanEmail,
            full_name: finalName,
            avatar_url: avatarUrl,
            student_id: finalStudentId,
            role: finalRole
        };

        await this.upsertProfileSafe(userObj);

        this.currentUser = userObj;
        localStorage.setItem('ELAW_CURRENT_USER', JSON.stringify(this.currentUser));
        sessionStorage.setItem('ELAW_LOGIN_LOGGED', 'true');
        if (finalRole === 'teacher') {
            sessionStorage.setItem('ELAW_TEACHER_SESSION_VERIFIED', 'true');
        }

        await this.logAction('login', `เข้าสู่ระบบด้วย Gmail: ${cleanEmail} (${finalName})`);
        return this.currentUser;
    }

    // ตรวจสอบสิทธิ์การเป็นครูผู้สอนที่เข้าสู่ระบบอย่างถูกต้อง (ต้องอยู่ในรายชื่อ TEACHER_EMAILS เท่านั้น)
    isAuthorizedTeacher() {
        if (!this.currentUser || !this.currentUser.email) return false;
        const email = this.currentUser.email.toLowerCase();
        const allowedEmails = (window.ELAW_CONFIG?.TEACHER_EMAILS || []).map(e => e.toLowerCase());
        const isWhitelisted = allowedEmails.includes(email);
        const sessionVerified = sessionStorage.getItem('ELAW_TEACHER_SESSION_VERIFIED') === 'true';
        return Boolean(isWhitelisted && this.currentUser.role === 'teacher' && sessionVerified);
    }

    requireAuth(actionLabel = 'ดำเนินการ') {
        if (!this.currentUser || !this.currentUser.email) {
            throw new Error(`กรุณาเข้าสู่ระบบด้วย Gmail ก่อน${actionLabel}`);
        }
        return this.currentUser;
    }

    requireTeacher(actionLabel = 'จัดการข้อมูลระบบ') {
        if (!this.isAuthorizedTeacher()) {
            throw new Error(`ปฏิเสธการเข้าถึง: เฉพาะครูผู้สอนที่เข้าสู่ระบบแล้วเท่านั้นจึงสามารถ${actionLabel}ได้`);
        }
        return this.currentUser;
    }

    isMemberOfGroup(grp) {
        if (!grp || !this.currentUser || !this.currentUser.email) return false;
        if (this.isAuthorizedTeacher()) return true;
        const myEmail = this.currentUser.email.toLowerCase();
        if (grp.leader_email?.toLowerCase() === myEmail) return true;
        if (Array.isArray(grp.members_list)) {
            return grp.members_list.some(m => m.email?.toLowerCase() === myEmail);
        }
        return false;
    }

    async signOut() {
        const prevUser = this.currentUser;

        // 1. ล้างสถานะผู้ใช้ในหน่วยความจำและ Storage ทันที (ไม่ต้องรอ Network)
        this.currentUser = null;
        sessionStorage.setItem('ELAW_MANUAL_LOGOUT', 'true');
        this.clearSupabaseAuthStorage();

        // 2. สั่ง Sign Out จาก Supabase Auth ทั้งแบบ Local และ Global พร้อมจำกัดเวลาไม่ให้ค้าง
        if (this.isConnected && this.client) {
            try {
                await this.withTimeout(this.client.auth.signOut({ scope: 'local' }), 1500);
            } catch (e) { }
            this.withTimeout(this.client.auth.signOut(), 2000).catch(() => { });
        }

        // 3. ล้าง Storage ซ้ำอีกครั้งเผื่อ Supabase SDK เขียนค่ากลับระหว่างคลียร์
        this.clearSupabaseAuthStorage();

        // 4. บันทึก Log การออกจากระบบแบบไม่บล็อกการออกจากระบบ
        if (prevUser && prevUser.email) {
            this.withTimeout(this.logAction('logout', `ออกจากระบบ: ${prevUser.email}`), 1500).catch(() => { });
        }
    }

    // ดึงรายชื่อนักเรียนที่ลงทะเบียนเข้าใช้งานจริง (จาก Supabase + รายการที่บันทึกจริง)
    async getAllRegisteredStudents() {
        const localUsers = this.getLocalData('ELAW_REAL_USERS', []).filter(u => u.role === 'student');

        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.client
                    .from('profiles')
                    .select('email, full_name, student_id, role')
                    .eq('role', 'student')
                    .order('full_name', { ascending: true });

                if (!error && data) {
                    const merged = [...data];
                    localUsers.forEach(lu => {
                        if (!merged.some(m => m.email.toLowerCase() === lu.email.toLowerCase())) {
                            merged.push(lu);
                        }
                    });
                    return merged;
                }
            } catch (err) {
                console.warn('Error fetching students:', err);
            }
        }
        return localUsers;
    }

    // ========================================================================
    // ระบบสร้างกลุ่ม ดึงเพื่อนเข้ากลุ่ม และจัดการโครงงาน PBL
    // ========================================================================
    async getMyGroup() {
        if (!this.currentUser) return null;
        const myEmail = this.currentUser.email.toLowerCase();
        const allGroups = await this.getAllPblProjects();

        return allGroups.find(g => {
            if (g.leader_email?.toLowerCase() === myEmail) return true;
            if (Array.isArray(g.members_list)) {
                return g.members_list.some(m => m.email?.toLowerCase() === myEmail);
            }
            return false;
        }) || null;
    }

    async createGroup(groupName) {
        if (!this.currentUser) throw new Error('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนสร้างกลุ่ม');

        const cleanName = groupName.trim();
        if (!cleanName) throw new Error('กรุณาระบุชื่อกลุ่ม');

        const allGroups = await this.getAllPblProjects();
        if (allGroups.some(g => g.group_name.toLowerCase() === cleanName.toLowerCase())) {
            throw new Error('มีชื่อกลุ่มนี้ในระบบแล้ว กรุณาตั้งชื่อกลุ่มอื่น');
        }

        const now = new Date().toISOString();
        const newGroup = {
            id: this.generateUuid(cleanName + '_' + Date.now()),
            group_name: cleanName,
            leader_email: this.currentUser.email.toLowerCase(),
            leader_name: this.currentUser.full_name,
            members_list: [
                {
                    email: this.currentUser.email.toLowerCase(),
                    full_name: this.currentUser.full_name,
                    student_id: this.currentUser.student_id || ''
                }
            ],
            current_step: 1,
            step1_topic: { dramaTitle: '', problemSummary: '', legalSections: '' },
            step2_plan: { characters: '', scriptOutline: '' },
            step3_execution: { productionLog: '', mediaDraftUrl: '' },
            step4_conclusion: { legalFactCheck: '', ethicalTakeaway: '' },
            step5_presentation: { finalVideoUrl: '', presentationReflection: '' },
            rubric_score: {},
            total_rubric_score: 0,
            teacher_feedback: '',
            status: 'in_progress',
            updated_at: now,
            created_at: now
        };

        const saved = await this.savePblProject(newGroup);
        await this.logAction('create_group', `สร้างกลุ่มโครงงานใหม่: "${cleanName}"`);
        return saved;
    }

    async addFriendToMyGroup(friendObj) {
        const myGroup = await this.getMyGroup();
        if (!myGroup) throw new Error('กรุณาสร้างกลุ่มก่อนดึงเพื่อนเข้ากลุ่ม');

        const friendEmail = friendObj.email.trim().toLowerCase();
        const friendName = friendObj.full_name.trim();
        const friendSid = friendObj.student_id || '';

        if (!Array.isArray(myGroup.members_list)) {
            myGroup.members_list = [];
        }

        if (myGroup.members_list.some(m => m.email.toLowerCase() === friendEmail)) {
            throw new Error(`${friendName} อยู่ในกลุ่มนี้แล้ว`);
        }

        const allGroups = await this.getAllPblProjects();
        const otherGroup = allGroups.find(g =>
            g.id !== myGroup.id &&
            Array.isArray(g.members_list) &&
            g.members_list.some(m => m.email.toLowerCase() === friendEmail)
        );
        if (otherGroup) {
            throw new Error(`${friendName} มีกลุ่มอยู่แล้ว (กลุ่ม "${otherGroup.group_name}")`);
        }

        await this.upsertProfileSafe({
            email: friendEmail,
            full_name: friendName,
            student_id: friendSid,
            role: 'student'
        });

        myGroup.members_list.push({
            email: friendEmail,
            full_name: friendName,
            student_id: friendSid
        });

        const updated = await this.savePblProject(myGroup);
        await this.logAction('add_group_member', `ดึง ${friendName} (${friendEmail}) เข้ากลุ่ม "${myGroup.group_name}"`);
        return updated;
    }

    ensureLeaderInMembersList(grp) {
        if (!grp) return grp;
        const leaderEmail = (grp.leader_email || grp.user_email || '').trim().toLowerCase();
        const leaderName = (grp.leader_name || grp.student_name || leaderEmail).trim();
        let list = Array.isArray(grp.members_list) ? [...grp.members_list] : [];

        if (leaderEmail && !list.some(m => (m.email || '').toLowerCase() === leaderEmail)) {
            list.unshift({
                email: leaderEmail,
                full_name: leaderName,
                student_id: ''
            });
        }
        return {
            ...grp,
            leader_email: leaderEmail,
            leader_name: leaderName,
            members_list: list
        };
    }

    async removeMemberFromMyGroup(memberEmail) {
        const myGroup = await this.getMyGroup();
        if (!myGroup) return null;

        const targetEmail = (memberEmail || '').trim().toLowerCase();
        if (myGroup.leader_email && targetEmail === myGroup.leader_email.toLowerCase()) {
            throw new Error('ผู้สร้างกลุ่มไม่สามารถลบตัวเองออกจากกลุ่มได้');
        }

        myGroup.members_list = (myGroup.members_list || []).filter(
            m => m.email.toLowerCase() !== targetEmail
        );

        const updated = await this.savePblProject(this.ensureLeaderInMembersList(myGroup));
        await this.logAction('remove_group_member', `นำสมาชิก ${targetEmail} ออกจากกลุ่ม "${myGroup.group_name}"`);
        return updated;
    }

    async leaveMyGroup() {
        this.requireAuth('ออกจากกลุ่ม');
        const myGroup = await this.getMyGroup();
        if (!myGroup) throw new Error('ไม่พบกลุ่มของคุณ');

        const myEmail = this.currentUser.email.toLowerCase();
        const remainingMembers = (myGroup.members_list || []).filter(
            m => (m.email || '').toLowerCase() !== myEmail
        );

        // หากไม่มีสมาชิกเหลือในกลุ่มเลย ให้ลบกลุ่มออกจากระบบ
        if (remainingMembers.length === 0) {
            const localGroups = this.getLocalData('ELAW_REAL_GROUPS', []).filter(g => g.id !== myGroup.id);
            this.setLocalData('ELAW_REAL_GROUPS', localGroups);

            if (this.isConnected && this.client) {
                try {
                    await this.client.from('pbl_projects').delete().eq('id', myGroup.id);
                } catch (err) {
                    console.warn('Supabase delete group notice:', err);
                }
            }
            await this.logAction('leave_group', `ออกจากกลุ่มและยกเลิกกลุ่ม "${myGroup.group_name}"`);
            return null;
        }

        // หากยังมีสมาชิกคนอื่นเหลืออยู่ และผู้ที่ออกคือผู้สร้างกลุ่ม ให้ส่งต่อสิทธิ์ผู้สร้างกลุ่มให้สมาชิกคนถัดไป
        myGroup.members_list = remainingMembers;
        if ((myGroup.leader_email || '').toLowerCase() === myEmail) {
            myGroup.leader_email = remainingMembers[0].email.toLowerCase();
            myGroup.leader_name = remainingMembers[0].full_name;
        }

        await this.savePblProject(myGroup);
        await this.logAction('leave_group', `ออกจากกลุ่ม "${myGroup.group_name}"`);
        return null;
    }

    async savePblProject(projectData) {
        const now = new Date().toISOString();
        const record = {
            ...projectData,
            updated_at: now,
            created_at: projectData.created_at || now
        };

        // บันทึกลง Local Sync เสมอเพื่อป้องกันข้อมูลสูญหาย
        const localGroups = this.getLocalData('ELAW_REAL_GROUPS', []);
        const idx = localGroups.findIndex(g => g.id === record.id);
        if (idx >= 0) localGroups[idx] = record;
        else localGroups.unshift(record);
        this.setLocalData('ELAW_REAL_GROUPS', localGroups);

        // บันทึกลงตาราง pbl_projects ใน Supabase
        if (this.isConnected && this.client) {
            try {
                const payload = {
                    id: record.id,
                    group_name: record.group_name,
                    leader_email: record.leader_email,
                    leader_name: record.leader_name,
                    members_list: record.members_list || [],
                    current_step: record.current_step || 1,
                    step1_topic: record.step1_topic || {},
                    step2_plan: record.step2_plan || {},
                    step3_execution: record.step3_execution || {},
                    step4_conclusion: record.step4_conclusion || {},
                    step5_presentation: record.step5_presentation || {},
                    rubric_score: record.rubric_score || {},
                    total_rubric_score: record.total_rubric_score || 0,
                    teacher_feedback: record.teacher_feedback || '',
                    status: record.status || 'in_progress',
                    updated_at: now
                };
                const { error } = await this.client.from('pbl_projects').upsert(payload, { onConflict: 'id' });
                if (error) {
                    // รองรับโครงสร้างตาราง pbl_projects รุ่นแรกที่ใช้ user_email และ members (text)
                    await this.client.from('pbl_projects').upsert({
                        id: record.id,
                        user_email: record.leader_email,
                        student_name: record.leader_name,
                        group_name: record.group_name,
                        members: (record.members_list || []).map(m => `${m.full_name} (${m.email})`).join(', '),
                        current_step: record.current_step || 1,
                        step1_topic: record.step1_topic || {},
                        step2_plan: record.step2_plan || {},
                        step3_execution: record.step3_execution || {},
                        step4_conclusion: record.step4_conclusion || {},
                        step5_presentation: record.step5_presentation || {},
                        rubric_score: record.rubric_score || {},
                        total_rubric_score: record.total_rubric_score || 0,
                        teacher_feedback: record.teacher_feedback || '',
                        status: record.status || 'in_progress',
                        updated_at: now
                    });
                }
            } catch (err) {
                console.warn('Supabase pbl_projects sync warning:', err);
            }
        }

        return record;
    }

    async getAllPblProjects() {
        const localGroups = this.getLocalData('ELAW_REAL_GROUPS', []).map(g => this.ensureLeaderInMembersList(g));

        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.client
                    .from('pbl_projects')
                    .select('*')
                    .order('updated_at', { ascending: false });

                if (!error && data && data.length > 0) {
                    const normalized = data.map(row => this.ensureLeaderInMembersList({
                        ...row,
                        leader_email: row.leader_email || row.user_email || '',
                        leader_name: row.leader_name || row.student_name || '',
                        members_list: Array.isArray(row.members_list)
                            ? row.members_list
                            : (row.user_email ? [{ email: row.user_email, full_name: row.student_name || row.user_email }] : [])
                    }));
                    this.setLocalData('ELAW_REAL_GROUPS', normalized);
                    return normalized;
                }
            } catch (err) {
                console.warn('Error fetching pbl_projects:', err);
            }
        }
        return localGroups;
    }

    // ========================================================================
    // ระบบบันทึกและดึงประวัติการใช้งาน (user_logs)
    // ========================================================================
    async logAction(actionType, actionDetail, metadata = {}) {
        const logEntry = {
            id: Date.now() + Math.floor(Math.random() * 1000),
            user_email: this.currentUser?.email || 'guest',
            user_name: this.currentUser?.full_name || 'ผู้เยี่ยมชม',
            action_type: actionType,
            action_detail: actionDetail,
            metadata: metadata,
            created_at: new Date().toISOString()
        };

        const localLogs = this.getLocalData('ELAW_REAL_LOGS', []);
        localLogs.unshift(logEntry);
        if (localLogs.length > 500) localLogs.pop();
        this.setLocalData('ELAW_REAL_LOGS', localLogs);

        if (this.isConnected && this.client) {
            try {
                await this.client.from('user_logs').insert([{
                    user_email: logEntry.user_email,
                    user_name: logEntry.user_name,
                    action_type: logEntry.action_type,
                    action_detail: logEntry.action_detail,
                    metadata: logEntry.metadata
                }]);
            } catch (err) {
                console.warn('Supabase user_logs sync warning:', err);
            }
        }
        return logEntry;
    }

    async getUserLogs() {
        const localLogs = this.getLocalData('ELAW_REAL_LOGS', []);
        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.client
                    .from('user_logs')
                    .select('*')
                    .order('created_at', { ascending: false })
                    .limit(300);

                if (!error && data && data.length > 0) {
                    return data;
                }
            } catch (err) { }
        }
        return localLogs;
    }

    // ========================================================================
    // คะแนนแบบทดสอบ (exam_scores) และความพึงพอใจ (satisfaction_surveys)
    // ========================================================================
    async saveExamScore({ examType, score, totalQuestions, answers, durationSeconds }) {
        if (!this.currentUser) throw new Error('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนส่งคำตอบ');

        const record = {
            id: Date.now(),
            user_email: this.currentUser.email,
            student_name: this.currentUser.full_name,
            exam_type: examType,
            score: score,
            total_questions: totalQuestions,
            answers: answers,
            duration_seconds: durationSeconds,
            created_at: new Date().toISOString()
        };

        const localScores = this.getLocalData('ELAW_REAL_SCORES', []);
        localScores.unshift(record);
        this.setLocalData('ELAW_REAL_SCORES', localScores);

        if (this.isConnected && this.client) {
            try {
                await this.client.from('exam_scores').insert([{
                    user_email: record.user_email,
                    student_name: record.student_name,
                    exam_type: record.exam_type,
                    score: record.score,
                    total_questions: record.total_questions,
                    answers: record.answers,
                    duration_seconds: record.duration_seconds
                }]);
            } catch (err) {
                console.warn('Supabase exam_scores sync warning:', err);
            }
        }

        await this.logAction('exam_submit', `ส่งแบบทดสอบ${examType === 'pretest' ? 'ก่อนเรียน' : 'หลังเรียน'} ได้ ${score}/${totalQuestions} คะแนน`);
        return record;
    }

    async getAllExamScores() {
        const localScores = this.getLocalData('ELAW_REAL_SCORES', []);
        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.client
                    .from('exam_scores')
                    .select('*')
                    .order('created_at', { ascending: false });

                if (!error && data && data.length > 0) return data;
            } catch (err) { }
        }
        return localScores;
    }

    async saveSatisfactionSurvey({ ratings, averageScore, suggestion }) {
        if (!this.currentUser) throw new Error('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนส่งแบบประเมิน');

        const record = {
            id: Date.now(),
            user_email: this.currentUser.email,
            student_name: this.currentUser.full_name,
            ratings: ratings,
            average_score: Number(averageScore),
            suggestion: suggestion || '',
            created_at: new Date().toISOString()
        };

        const localSurveys = this.getLocalData('ELAW_REAL_SURVEYS', []);
        localSurveys.unshift(record);
        this.setLocalData('ELAW_REAL_SURVEYS', localSurveys);

        if (this.isConnected && this.client) {
            try {
                await this.client.from('satisfaction_surveys').insert([{
                    user_email: record.user_email,
                    student_name: record.student_name,
                    ratings: record.ratings,
                    average_score: record.average_score,
                    suggestion: record.suggestion
                }]);
            } catch (err) {
                console.warn('Supabase satisfaction_surveys sync warning:', err);
            }
        }

        await this.logAction('survey_submit', `ส่งแบบประเมินความพึงพอใจ (${averageScore}/5.00)`);
        return record;
    }

    async getAllSurveys() {
        const localSurveys = this.getLocalData('ELAW_REAL_SURVEYS', []);
        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.client
                    .from('satisfaction_surveys')
                    .select('*')
                    .order('created_at', { ascending: false });

                if (!error && data && data.length > 0) return data;
            } catch (err) { }
        }
        return localSurveys;
    }

    // ========================================================================
    // ระบบจัดการบทเรียนของครู (เพิ่ม / ลบ / แก้ไข บทเรียน ซิงค์ผ่าน Supabase & LocalStorage)
    // ========================================================================
    async loadLessonsCatalog() {
        localStorage.removeItem('ELAW_CUSTOM_CATEGORIES');
        if (this.isConnected && this.client) {
            try {
                const { data, error } = await this.withTimeout(
                    this.client
                        .from('user_logs')
                        .select('metadata, created_at')
                        .eq('action_type', 'SYSTEM_LESSONS_CATALOG_CCA_V2')
                        .order('created_at', { ascending: false })
                        .limit(1),
                    3500
                );

                if (!error && data && data.length > 0 && Array.isArray(data[0]?.metadata?.categories)) {
                    window.ELAW_DATA.categories = data[0].metadata.categories;
                    this.setLocalData('ELAW_CUSTOM_CATEGORIES_CCA_V2', data[0].metadata.categories);
                    return window.ELAW_DATA.categories;
                }
            } catch (err) {
                console.warn('Load lessons catalog from Supabase notice:', err);
            }
        }

        const localCats = this.getLocalData('ELAW_CUSTOM_CATEGORIES_CCA_V2', null);
        if (Array.isArray(localCats) && localCats.length > 0) {
            window.ELAW_DATA.categories = localCats;
        }
        return window.ELAW_DATA.categories;
    }

    async saveLessonsCatalog(categories, actionDetail = 'ครูอัปเดตรายการบทเรียน') {
        this.requireTeacher('จัดการบทเรียน');
        window.ELAW_DATA.categories = categories;
        this.setLocalData('ELAW_CUSTOM_CATEGORIES_CCA_V2', categories);

        if (this.isConnected && this.client) {
            try {
                await this.client.from('user_logs').insert([{
                    user_email: this.currentUser?.email || 'teacher@elaw.ac.th',
                    user_name: this.currentUser?.full_name || 'ครูผู้สอน',
                    action_type: 'SYSTEM_LESSONS_CATALOG_CCA_V2',
                    action_detail: actionDetail,
                    metadata: { categories }
                }]);
            } catch (err) {
                console.warn('Save lessons catalog to Supabase notice:', err);
            }
        }
        return categories;
    }

    getLocalData(key, defaultVal) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : defaultVal;
        } catch (e) {
            return defaultVal;
        }
    }

    setLocalData(key, val) {
        localStorage.setItem(key, JSON.stringify(val));
    }
}

window.elawService = new ElawSupabaseService();
