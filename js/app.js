/**
 * ELaw Application Controller (เชื่อมต่อข้อมูลจริงผ่าน Supabase 100%)
 * รองรับหน้าสำหรับนักเรียน (index.html) และหน้าสำหรับครูผู้สอนแยกกัน (teacher.html)
 */

class ElawApp {
    constructor() {
        this.isTeacherPage = window.location.pathname.toLowerCase().includes('teacher.html');
        this.currentView = this.isTeacherPage ? 'teacher-board' : 'lessons';
        this.activePblStep = 1;
        this.activeExamType = 'pretest';
        this.examStartTime = null;
        this.selectedModuleFilter = 'all';
        this.myGroup = null;
        this.padletViewMode = 'wall';
        this.teacherScoresCache = [];
        this.teacherScoreFilter = 'all';
        this.aiCoachMessages = [];
        this.aiCoachLoading = false;
    }

    // ตรวจสอบสิทธิ์ครูผู้สอนอย่างเข้มงวด (หากไม่ได้รับอนุญาตจะล้างหน้าจอและส่งกลับหน้า Login ทันที)
    ensureTeacherAccess() {
        if (!window.elawService.isAuthorizedTeacher()) {
            const ws = document.getElementById('teacher-protected-workspace');
            if (ws) ws.innerHTML = '';
            window.location.replace('teacher-login.html');
            return false;
        }
        return true;
    }

    async init() {
        if (this.initialized) return;
        this.initialized = true;

        // 1. แสดงผลหน้าจอและบทเรียนทันทีโดยไม่ต้องรอ Network / Supabase (0ms Render)
        this.updateNavbarUserUI();
        this.populateSettingsModal();

        if (localStorage.getItem('ELAW_GEMINI_HIDDEN') === 'true') {
            this.toggleGeminiFab(false);
        }

        if (!this.isTeacherPage) {
            this.renderNetflixLessons();
            this.renderSurveyView();
        }

        // 2. ตรวจสอบ Session และซิงค์ข้อมูลจาก Supabase แบบ Asynchronous
        await window.elawService.checkAuthSession();

        if (this.isTeacherPage) {
            if (!this.ensureTeacherAccess()) return;
        }

        this.updateNavbarUserUI();
        await window.elawService.loadLessonsCatalog();

        if (this.isTeacherPage) {
            await this.renderTeacherPortal();
            await window.elawService.logAction('visit_teacher_page', 'เข้าสู่หน้าสำหรับครูผู้สอน');
        } else {
            this.renderNetflixLessons();
            await this.refreshStudentGroupAndPbl();
            await this.renderPblSharedBoard();
            await this.renderExamView();
            this.renderSurveyView();
            await window.elawService.logAction('visit_student_page', 'เข้าสู่หน้าหลักนักเรียน');
        }
    }

    // ========================================================================
    // สลับหน้าจอ (Navigation)
    // ========================================================================
    async switchView(viewName) {
        if (viewName.startsWith('teacher-') && !this.ensureTeacherAccess()) {
            return;
        }

        this.currentView = viewName;
        document.querySelectorAll('.elaw-view-section').forEach(el => el.classList.add('d-none'));
        const target = document.getElementById(`view-${viewName}`);
        if (target) target.classList.remove('d-none');

        document.querySelectorAll('.elaw-nav-link').forEach(link => {
            link.classList.toggle('active', link.dataset.view === viewName);
        });

        window.scrollTo({ top: 0, behavior: 'smooth' });

        if (viewName === 'pbl') {
            await this.refreshStudentGroupAndPbl();
        } else if (viewName === 'board') {
            await this.renderPblSharedBoard();
        } else if (viewName === 'exams') {
            this.examStartTime = Date.now();
            await this.renderExamView();
        } else if (viewName === 'survey') {
            this.renderSurveyView();
        } else if (viewName.startsWith('teacher-')) {
            await this.renderTeacherPortal();
        }
    }

    // ========================================================================
    // ระบบเข้าสู่ระบบด้วย Gmail (Supabase Auth & Profiles)
    // ========================================================================
    updateNavbarUserUI() {
        const user = window.elawService.currentUser;
        const guestArea = document.getElementById('nav-guest-area');
        const userArea = document.getElementById('nav-user-area');

        if (!guestArea || !userArea) return;

        if (user) {
            guestArea.classList.add('d-none');
            userArea.classList.remove('d-none');
            document.getElementById('nav-user-name').textContent = user.full_name;
            document.getElementById('nav-user-email').textContent = user.email;
            const avatarEl = document.getElementById('nav-user-avatar');
            if (avatarEl) {
                avatarEl.src = user.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(user.full_name)}&background=E50914&color=fff`;
            }
        } else {
            guestArea.classList.remove('d-none');
            userArea.classList.add('d-none');
        }
    }

    openLoginModal() {
        const modalEl = document.getElementById('gmailLoginModal');
        if (modalEl) new bootstrap.Modal(modalEl).show();
    }

    toggleGeminiFab(show) {
        const wrapper = document.getElementById('gemini-fab-wrapper');
        const restoreBtn = document.getElementById('gemini-restore-btn');
        if (!wrapper) return;

        if (show) {
            if (restoreBtn) restoreBtn.classList.add('d-none');
            wrapper.classList.remove('d-none', 'sliding-to-edge');
            localStorage.setItem('ELAW_GEMINI_HIDDEN', 'false');
        } else {
            wrapper.classList.add('sliding-to-edge');
            localStorage.setItem('ELAW_GEMINI_HIDDEN', 'true');
            setTimeout(() => {
                wrapper.classList.add('d-none');
                wrapper.classList.remove('sliding-to-edge');
                if (restoreBtn) restoreBtn.classList.remove('d-none');
            }, 220);
        }
    }

    async handleGoogleOAuthLogin() {
        try {
            await window.elawService.signInWithGoogle();
        } catch (err) {
            const msg = err?.message || 'ไม่สามารถเชื่อมต่อระบบเข้าสู่ระบบด้วย Google ได้ในขณะนี้';
            this.showToast(msg, 'danger');
            await this.showAlertDialog(msg, 'warning', 'ไม่สามารถเข้าสู่ระบบด้วย Google ได้');
        }
    }

    async showGoogleAccountPickerDialog() {
        const savedUsers = window.elawService.getLocalData('ELAW_REAL_USERS', []);
        const accounts = Array.isArray(savedUsers) && savedUsers.length > 0
            ? savedUsers
            : [
                {
                    email: 'bunnawach01@gmail.com',
                    full_name: 'Bunnawach',
                    role: 'student'
                }
            ];

        return new Promise(resolve => {
            const existing = document.getElementById('elaw-custom-dialog');
            if (existing) existing.remove();

            const backdrop = document.createElement('div');
            backdrop.id = 'elaw-custom-dialog';
            backdrop.className = 'elaw-dialog-backdrop';
            backdrop.innerHTML = `
                <div class="elaw-dialog-box text-start" style="max-width: 420px;">
                    <div class="text-center mb-3">
                        <svg width="32" height="32" viewBox="0 0 24 24" class="mb-2">
                            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                        </svg>
                        <h5 class="fw-bold text-white mb-1">เลือกบัญชีเพื่อดำเนินการต่อใน ELaw</h5>
                        <p class="text-secondary small mb-0">คลิกเลือกบัญชี Google ของคุณเพื่อเข้าสู่ระบบ</p>
                    </div>
                    <div class="d-flex flex-column gap-2 mb-3">
                        ${accounts.map((u, idx) => {
                            const avatar = u.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(u.full_name || u.email)}&background=E50914&color=fff`;
                            return `
                                <button type="button" class="btn btn-dark border border-secondary d-flex align-items-center gap-3 p-2 rounded-3 text-start google-acc-choice"
                                        data-idx="${idx}">
                                    <img src="${this.escapeAttr(avatar)}" alt="Avatar" class="rounded-circle" width="38" height="38">
                                    <div class="lh-sm overflow-hidden">
                                        <div class="fw-bold text-white small text-truncate">${this.escapeHtml(u.full_name || u.email)}</div>
                                        <div class="text-secondary text-truncate" style="font-size:0.78rem;">${this.escapeHtml(u.email)}</div>
                                    </div>
                                </button>
                            `;
                        }).join('')}
                    </div>
                    <div class="text-center">
                        <button type="button" class="btn btn-sm btn-netflix-secondary px-4" id="google-picker-cancel">ยกเลิก</button>
                    </div>
                </div>
            `;
            document.body.appendChild(backdrop);

            backdrop.querySelectorAll('.google-acc-choice').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const chosen = accounts[Number(btn.dataset.idx)];
                    backdrop.remove();
                    if (chosen) {
                        await window.elawService.signInWithGmailForm({
                            email: chosen.email,
                            fullName: chosen.full_name,
                            studentId: chosen.student_id || '',
                            role: this.isTeacherPage ? 'teacher' : (chosen.role || 'student')
                        });
                        this.updateNavbarUserUI();
                        const modalEl = document.getElementById('gmailLoginModal');
                        if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();

                        if (!this.isTeacherPage) {
                            this.renderTeamAndPblSection();
                            this.renderExamView();
                            this.renderSurveyView();
                            this.renderPblSharedBoard();
                        } else {
                            await this.renderTeacherPortal();
                        }
                        this.showToast(`เข้าสู่ระบบสำเร็จ: ${chosen.full_name}`, 'success');
                        await this.showAlertDialog(`ยินดีต้อนรับ "${chosen.full_name}" เข้าสู่ระบบเรียบร้อยแล้ว`, 'success', 'เข้าสู่ระบบสำเร็จ');
                    }
                    resolve(true);
                });
            });

            backdrop.querySelector('#google-picker-cancel')?.addEventListener('click', () => {
                backdrop.remove();
                resolve(false);
            });
        });
    }

    async handleGmailFormSubmit(e) {
        e.preventDefault();
        const email = document.getElementById('login-gmail-input').value.trim();
        const password = document.getElementById('login-password-input')?.value.trim() || '';
        const fullName = document.getElementById('login-name-input').value.trim();
        const studentId = document.getElementById('login-studentid-input')?.value.trim() || '';
        const role = this.isTeacherPage ? 'teacher' : 'student';

        if (!email || !fullName) {
            this.showToast('กรุณากรอก Gmail และชื่อ-นามสกุล', 'warning');
            return;
        }

        try {
            await window.elawService.signInWithGmailForm({ email, password, fullName, studentId, role });
            this.updateNavbarUserUI();

            const modalEl = document.getElementById('gmailLoginModal');
            bootstrap.Modal.getInstance(modalEl)?.hide();

            if (!this.isTeacherPage) {
                await this.refreshStudentGroupAndPbl();
                await this.renderPblSharedBoard();
                await this.renderExamView();
                this.renderSurveyView();
            } else {
                await this.renderTeacherPortal();
            }
            this.showToast(`เข้าสู่ระบบสำเร็จ: ${fullName}`, 'success');
            await this.showAlertDialog(`ยินดีต้อนรับ "${fullName}" เข้าสู่ระบบเรียบร้อยแล้ว`, 'success', 'เข้าสู่ระบบสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'แจ้งเตือนการเข้าสู่ระบบ');
        }
    }

    async handleLogout() {
        const confirmed = await this.showConfirmDialog('คุณต้องการออกจากระบบใช่หรือไม่?', 'ยืนยันการออกจากระบบ');
        if (!confirmed) return;

        // ล้างสถานะและอัปเดต UI ทันทีโดยไม่รอ Network
        this.myGroup = null;
        await window.elawService.signOut();
        this.updateNavbarUserUI();

        if (this.isTeacherPage) {
            const ws = document.getElementById('teacher-protected-workspace');
            if (ws) ws.innerHTML = '';
            await this.showAlertDialog('ออกจากระบบครูผู้สอนเรียบร้อยแล้ว', 'info', 'ออกจากระบบสำเร็จ');
            window.location.replace('teacher-login.html');
            return;
        }

        // อัปเดตหน้าจอส่วนที่ต้องใช้สิทธิ์ Login ทันที
        this.renderTeamAndPblSection();
        this.renderExamView();
        this.renderSurveyView();
        this.renderPblSharedBoard();

        this.showToast('ออกจากระบบเรียบร้อยแล้ว', 'info');
        await this.showAlertDialog('ออกจากระบบเรียบร้อยแล้ว', 'info', 'ออกจากระบบสำเร็จ');
    }

    // ========================================================================
    // หน้าเนื้อหาและวิดีโอสไตล์ Netflix
    // ========================================================================
    filterModule(catId) {
        this.selectedModuleFilter = catId;
        document.querySelectorAll('.module-filter-btn').forEach(btn => {
            btn.classList.toggle('btn-netflix-red', btn.dataset.cat === catId);
            btn.classList.toggle('btn-netflix-secondary', btn.dataset.cat !== catId);
        });
        this.renderNetflixLessons();
    }

    renderNetflixLessons() {
        const container = document.getElementById('netflix-rows-container');
        if (!container) return;

        const searchKeyword = (document.getElementById('lesson-search-input')?.value || '').trim().toLowerCase();
        const categories = window.ELAW_DATA.categories.filter(cat =>
            this.selectedModuleFilter === 'all' || cat.id === this.selectedModuleFilter
        );

        let html = '';
        categories.forEach(cat => {
            const filteredEpisodes = cat.episodes.filter(ep => {
                if (!searchKeyword) return true;
                return (
                    ep.title.toLowerCase().includes(searchKeyword) ||
                    ep.summary.toLowerCase().includes(searchKeyword) ||
                    ep.tag.toLowerCase().includes(searchKeyword)
                );
            });

            if (filteredEpisodes.length === 0) return;

            html += `
                <div class="netflix-section">
                    <div class="mb-3">
                        <h3 class="netflix-row-title">
                            <i class="bi bi-collection-play-fill text-danger"></i>
                            ${cat.title}
                        </h3>
                        <p class="text-secondary small mb-0">${cat.description}</p>
                    </div>
                    <div class="row g-4">
                        ${filteredEpisodes.map(ep => `
                            <div class="col-12 col-md-6 col-lg-4">
                                <div class="episode-card" onclick="window.elawApp.openEpisodeModal('${ep.id}')">
                                    <div class="episode-thumb-wrapper">
                                        <img src="${ep.thumbnail}" alt="${ep.title}" loading="lazy">
                                        <span class="ep-badge-top">${ep.epNumber} • ${ep.tag}</span>
                                        <span class="ep-duration-badge"><i class="bi bi-clock me-1"></i>${ep.duration}</span>
                                        <div class="episode-play-overlay">
                                            <div class="play-circle-btn">
                                                <i class="bi bi-play-fill"></i>
                                            </div>
                                        </div>
                                    </div>
                                    <div class="episode-body">
                                        <h5 class="episode-title">${ep.title}</h5>
                                        <p class="episode-summary">${ep.summary}</p>
                                        <div class="d-flex justify-content-between align-items-center pt-2 border-top border-secondary border-opacity-25">
                                            <span class="small text-danger fw-semibold">
                                                <i class="bi bi-play-circle-fill me-1"></i>ดูวิดีโอและเนื้อหา
                                            </span>
                                            <span class="badge bg-dark border border-secondary text-light">${ep.tag}</span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        });

        container.innerHTML = html || `
            <div class="text-center py-5 text-secondary">
                <h5>ไม่พบบทเรียนที่ค้นหา</h5>
            </div>
        `;
    }

    findEpisodeById(epId) {
        for (const cat of window.ELAW_DATA.categories) {
            const found = cat.episodes.find(e => e.id === epId);
            if (found) return { episode: found, category: cat };
        }
        return null;
    }

    async openEpisodeModal(epId) {
        const result = this.findEpisodeById(epId);
        if (!result) return;
        const { episode } = result;

        document.getElementById('modal-ep-badge').textContent = `${episode.epNumber} • ${episode.tag}`;
        document.getElementById('modal-ep-title').textContent = episode.title;
        document.getElementById('modal-ep-video').src = this.sanitizeUrl(episode.videoUrl);

        document.getElementById('modal-ep-sections').innerHTML = (episode.legalSections || [])
            .map(s => `<span class="badge bg-danger bg-opacity-25 text-danger border border-danger border-opacity-50 me-2 mb-2 px-3 py-2">${this.escapeHtml(s)}</span>`)
            .join('');

        document.getElementById('modal-ep-takeaways').innerHTML = (episode.keyTakeaways || [])
            .map(t => `<li class="mb-2">${this.escapeHtml(t)}</li>`)
            .join('');

        document.getElementById('modal-ep-casestudy').textContent = episode.caseStudy;
        document.getElementById('modal-ep-fullcontent').innerHTML = this.sanitizeHtml(episode.fullContent);

        const modalEl = document.getElementById('episodePlayerModal');
        const modal = new bootstrap.Modal(modalEl);
        modal.show();

        modalEl.addEventListener('hidden.bs.modal', () => {
            document.getElementById('modal-ep-video').src = '';
        }, { once: true });

        await window.elawService.logAction('watch_video', `เข้าเรียน: ${episode.epNumber} ${episode.title}`);
    }

    // ========================================================================
    // ระบบสร้างกลุ่ม ดึงเพื่อนเข้ากลุ่ม และทำโครงงาน 5 ขั้นตอน (#view-pbl)
    // ========================================================================
    async refreshStudentGroupAndPbl() {
        this.myGroup = await window.elawService.getMyGroup();
        await this.renderTeamAndPblSection();
    }

    async renderTeamAndPblSection() {
        const container = document.getElementById('student-pbl-main-area');
        if (!container) return;

        const user = window.elawService.currentUser;
        if (!user) {
            container.innerHTML = `
                <div class="elaw-panel text-center py-5">
                    <i class="bi bi-people-fill display-4 text-danger d-block mb-3"></i>
                    <h4 class="fw-bold mb-2">เข้าสู่ระบบเพื่อสร้างกลุ่มและทำโครงงาน</h4>
                    <p class="text-secondary mb-4">กรุณาเข้าสู่ระบบด้วย Gmail เพื่อสร้างกลุ่มใหม่ ดึงเพื่อนเข้ากลุ่ม หรือทำงานร่วมกับกลุ่มของคุณ</p>
                    <button class="btn btn-netflix-red px-4 py-2" onclick="window.elawApp.openLoginModal()">
                        <i class="bi bi-google me-2"></i>เข้าสู่ระบบด้วย Gmail
                    </button>
                </div>
            `;
            return;
        }

        // กรณีผู้เรียนยังไม่มีกลุ่ม ให้แสดงหน้าสร้างกลุ่มใหม่
        if (!this.myGroup) {
            container.innerHTML = `
                <div class="row justify-content-center">
                    <div class="col-lg-7">
                        <div class="elaw-panel">
                            <h4 class="fw-bold mb-2"><i class="bi bi-plus-circle-fill text-danger me-2"></i>สร้างกลุ่มโครงงานใหม่</h4>
                            <p class="text-secondary small mb-3">ตั้งชื่อกลุ่มของคุณ (ชื่อกลุ่มนี้จะแสดงบนกระดานโครงงาน PBL) จากนั้นคุณสามารถดึงเพื่อนเข้ามาในกลุ่มได้ทันที</p>
                            <form onsubmit="window.elawApp.handleCreateGroup(event)">
                                <div class="mb-3">
                                    <label class="form-label fw-semibold">ชื่อกลุ่ม <span class="text-danger">*</span></label>
                                    <input type="text" id="new-group-name-input" class="form-control form-control-dark" placeholder="ระบุชื่อกลุ่มของคุณ..." required>
                                </div>
                                <button type="submit" class="btn btn-netflix-red">
                                    <i class="bi bi-people-fill me-1"></i> สร้างกลุ่ม
                                </button>
                            </form>
                        </div>
                    </div>
                </div>
            `;
            return;
        }

        // กรณีมีกลุ่มแล้ว แสดงข้อมูลกลุ่ม รายชื่อสมาชิก ปุ่มดึงเพื่อนเข้ากลุ่ม และขั้นตอนโครงงาน 5 ขั้นตอน
        const grp = this.myGroup;
        const members = grp.members_list || [];
        const allStudents = await window.elawService.getAllRegisteredStudents();

        // กรองรายชื่อเพื่อนที่เคยล็อกอินในระบบ Supabase แล้วแต่ยังไม่ได้อยู่ในกลุ่มนี้
        const availableFriends = allStudents.filter(
            s => !members.some(m => m.email.toLowerCase() === s.email.toLowerCase())
        );

        const stepObj = window.ELAW_DATA.pblSteps.find(s => s.step === this.activePblStep);
        const formHtml = this.buildStepFormFields(grp, this.activePblStep);

        container.innerHTML = `
            <!-- ส่วนจัดการกลุ่มและดึงเพื่อนเข้ากลุ่ม -->
            <div class="elaw-panel mb-4">
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-3 pb-3 border-bottom border-secondary border-opacity-25">
                    <div>
                        <span class="badge bg-danger mb-1">กลุ่มของคุณ</span>
                        <h3 class="fw-bold mb-0">${this.escapeHtml(grp.group_name)}</h3>
                    </div>
                    <div class="d-flex flex-wrap gap-2">
                        <button class="btn btn-sm btn-outline-light" data-bs-toggle="collapse" data-bs-target="#pullFriendCollapse">
                            <i class="bi bi-person-plus-fill text-danger me-1"></i> ดึงเพื่อนเข้ากลุ่ม (${members.length} คน)
                        </button>
                        <button class="btn btn-sm btn-outline-info" onclick="window.elawApp.switchView('board')">
                            <i class="bi bi-kanban me-1"></i> ดูบนกระดานรวมทุกกลุ่ม
                        </button>
                        <button class="btn btn-sm btn-outline-danger" onclick="window.elawApp.handleLeaveGroup()">
                            <i class="bi bi-box-arrow-right me-1"></i> ออกจากกลุ่ม
                        </button>
                    </div>
                </div>

                <!-- รายชื่อสมาชิกในกลุ่มปัจจุบัน (ไม่มีปุ่มกากบาทท้ายชื่อ ใช้ปุ่มออกจากกลุ่มแทน) -->
                <div class="mb-2">
                    <span class="small text-secondary me-2">สมาชิกในกลุ่ม:</span>
                    <div class="d-inline-flex flex-wrap gap-2">
                        ${members.map(m => {
            const isLeader = grp.leader_email && m.email.toLowerCase() === grp.leader_email.toLowerCase();
            return `
                                <span class="member-chip">
                                    <i class="bi ${isLeader ? 'bi-star-fill text-warning' : 'bi-person-check-fill text-success'}"></i>
                                    <span>${this.escapeHtml(m.full_name)}</span>
                                    <small class="text-secondary">(${this.escapeHtml(m.email)})</small>
                                    ${isLeader ? `<span class="badge bg-danger bg-opacity-75 ms-1" style="font-size: 0.7rem;">ผู้สร้างกลุ่ม</span>` : ''}
                                </span>
                            `;
        }).join('')}
                    </div>
                </div>

                <!-- กล่องดึงเพื่อนเข้ากลุ่ม -->
                <div class="collapse mt-3" id="pullFriendCollapse">
                    <div class="p-3 rounded bg-black border border-secondary">
                        <div class="row g-3">
                            <div class="col-lg-6">
                                <label class="form-label small fw-semibold text-danger">เลือกดึงเพื่อนที่ลงทะเบียนในระบบแล้ว</label>
                                <div class="d-flex gap-2">
                                    <select id="select-classmate-to-pull" class="form-select form-select-dark">
                                        <option value="">-- เลือกเพื่อนในระบบ (${availableFriends.length} คน) --</option>
                                        ${availableFriends.map(f => `
                                            <option value="${this.escapeAttr(JSON.stringify(f))}">
                                                ${this.escapeHtml(f.full_name)} (${this.escapeHtml(f.email)})
                                            </option>
                                        `).join('')}
                                    </select>
                                    <button type="button" class="btn btn-netflix-red text-nowrap" onclick="window.elawApp.handlePullSelectedClassmate()">
                                        <i class="bi bi-person-plus-fill"></i> ดึงเข้ากลุ่ม
                                    </button>
                                </div>
                            </div>
                            <div class="col-lg-6">
                                <label class="form-label small fw-semibold text-info">หรือดึงเพื่อนโดยระบุชื่อและอีเมล Gmail</label>
                                <div class="input-group">
                                    <input type="text" id="custom-friend-name" class="form-control form-control-dark" placeholder="ชื่อ-นามสกุลเพื่อน">
                                    <input type="email" id="custom-friend-email" class="form-control form-control-dark" placeholder="friend@gmail.com">
                                    <button type="button" class="btn btn-outline-light" onclick="window.elawApp.handlePullCustomFriend()">
                                        เพิ่มเข้ากลุ่ม
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- แถบ 5 ขั้นตอนโครงงาน (PBL) -->
            <div class="pbl-stepper">
                ${window.ELAW_DATA.pblSteps.map(s => {
            const isDone = this.isStepCompleted(grp, s.step);
            const isActive = this.activePblStep === s.step;
            return `
                        <div class="pbl-step-tab ${isActive ? 'active' : ''} ${isDone ? 'completed' : ''}"
                             onclick="window.elawApp.selectPblStep(${s.step})">
                            <div class="step-circle">
                                ${isDone ? '<i class="bi bi-check-lg"></i>' : `<i class="bi ${s.icon}"></i>`}
                            </div>
                            <div class="fw-semibold small">${s.title}</div>
                        </div>
                    `;
        }).join('')}
            </div>

            <!-- ฟอร์มบันทึกงานของขั้นตอนที่เลือก -->
            <div class="elaw-panel">
                <div class="mb-3 pb-2 border-bottom border-secondary border-opacity-25">
                    <h4 class="fw-bold mb-1">${stepObj.fullTitle}</h4>
                    <p class="text-secondary small mb-0">${stepObj.description}</p>
                </div>

                ${formHtml}

                <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mt-4 pt-3 border-top border-secondary border-opacity-25">
                    <div>
                        ${this.activePblStep > 1 ? `
                            <button type="button" class="btn btn-netflix-secondary" onclick="window.elawApp.selectPblStep(${this.activePblStep - 1})">
                                <i class="bi bi-arrow-left"></i> ขั้นตอนก่อนหน้า
                            </button>
                        ` : ''}
                    </div>
                    <div class="d-flex gap-2">
                        <button type="button" class="btn btn-netflix-red" onclick="window.elawApp.saveCurrentPblStep(${this.activePblStep})">
                            <i class="bi bi-save2-fill"></i> บันทึกงานขั้นที่ ${this.activePblStep}
                        </button>
                        ${this.activePblStep < 5 ? `
                            <button type="button" class="btn btn-netflix-play" onclick="window.elawApp.saveAndNextPblStep(${this.activePblStep})">
                                ถัดไป <i class="bi bi-arrow-right"></i>
                            </button>
                        ` : ''}
                    </div>
                </div>

                ${grp.total_rubric_score > 0 ? `
                    <div class="alert alert-success bg-success bg-opacity-10 border-success text-light mt-3 mb-0">
                        <div class="d-flex justify-content-between align-items-center">
                            <strong><i class="bi bi-patch-check-fill me-1"></i>คะแนนประเมินจากครูผู้สอน:</strong>
                            <span class="badge bg-success fs-6">${grp.total_rubric_score} / 20 คะแนน</span>
                        </div>
                        ${grp.teacher_feedback ? `<div class="small mt-1">ข้อเสนอแนะ: ${this.escapeHtml(grp.teacher_feedback)}</div>` : ''}
                    </div>
                ` : ''}
            </div>
        `;
    }

    buildStepFormFields(grp, stepNum) {
        if (stepNum === 1) {
            const d = grp.step1_topic || {};
            return `
                <div class="mb-3">
                    <label class="form-label fw-semibold">ชื่อเรื่องละครสั้น <span class="text-danger">*</span></label>
                    <input type="text" id="pbl-s1-title" class="form-control form-control-dark"
                           placeholder="ระบุชื่อเรื่องละครสั้นของกลุ่ม..."
                           value="${this.escapeAttr(d.dramaTitle || '')}">
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">สถานการณ์ปัญหา <span class="text-danger">*</span></label>
                    <textarea id="pbl-s1-problem" rows="3" class="form-control form-control-dark"
                              placeholder="สรุปเหตุการณ์ปัญหาที่จะนำมาสร้างเป็นละครสั้น...">${this.escapeHtml(d.problemSummary || '')}</textarea>
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">มาตราของกฎหมายที่เกี่ยวข้อง <span class="text-danger">*</span></label>
                    <input type="text" id="pbl-s1-sections" class="form-control form-control-dark"
                           placeholder="ระบุมาตราที่เกี่ยวข้อง..."
                           value="${this.escapeAttr(d.legalSections || '')}">
                </div>
            `;
        } else if (stepNum === 2) {
            const d = grp.step2_plan || {};
            return `
                <div class="mb-3">
                    <label class="form-label fw-semibold">ตัวละครและการแบ่งหน้าที่ในกลุ่ม <span class="text-danger">*</span></label>
                    <input type="text" id="pbl-s2-characters" class="form-control form-control-dark"
                           placeholder="ระบุตัวละครและหน้าที่ของสมาชิกแต่ละคน..."
                           value="${this.escapeAttr(d.characters || '')}">
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">โครงเรื่องและบทละครสั้น (ฉากที่ 1 - 3) <span class="text-danger">*</span></label>
                    <textarea id="pbl-s2-script" rows="5" class="form-control form-control-dark"
                              placeholder="ฉากที่ 1 จุดเริ่มต้นเหตุการณ์...\nฉากที่ 2 ปัญหาความผิดที่เกิดขึ้น...\nฉากที่ 3 การใช้กฎหมายแก้ปัญหา...">${this.escapeHtml(d.scriptOutline || '')}</textarea>
                </div>
            `;
        } else if (stepNum === 3) {
            const d = grp.step3_execution || {};
            return `
                <div class="mb-3">
                    <label class="form-label fw-semibold">บันทึกการถ่ายทำและตัดต่อสื่อ <span class="text-danger">*</span></label>
                    <textarea id="pbl-s3-log" rows="4" class="form-control form-control-dark"
                              placeholder="สรุปการถ่ายทำ การตัดต่อ และการใส่คำบรรยายข้อกฎหมายในวิดีโอ...">${this.escapeHtml(d.productionLog || '')}</textarea>
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">ลิงก์ภาพเบื้องหลัง หรือวิดีโอฉบับร่าง (ถ้ามี)</label>
                    <input type="url" id="pbl-s3-drafturl" class="form-control form-control-dark"
                           placeholder="https://..."
                           value="${this.escapeAttr(d.mediaDraftUrl || '')}">
                </div>
            `;
        } else if (stepNum === 4) {
            const d = grp.step4_conclusion || {};
            return `
                <div class="mb-3">
                    <label class="form-label fw-semibold">สรุปข้อกฎหมายและอัตราโทษที่ตรวจสอบแล้ว <span class="text-danger">*</span></label>
                    <textarea id="pbl-s4-factcheck" rows="4" class="form-control form-control-dark"
                              placeholder="ระบุองค์ประกอบความผิดและผลทางกฎหมายที่ถูกต้องตามตัวบทกฎหมาย...">${this.escapeHtml(d.legalFactCheck || '')}</textarea>
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">ข้อคิดเตือนใจและการปฏิบัติอย่างรอบคอบ <span class="text-danger">*</span></label>
                    <textarea id="pbl-s4-ethics" rows="3" class="form-control form-control-dark"
                              placeholder="สรุปแนวทางป้องกันตัวและข้อคิดจากละครสั้นเรื่องนี้...">${this.escapeHtml(d.ethicalTakeaway || '')}</textarea>
                </div>
            `;
        } else {
            const d = grp.step5_presentation || {};
            return `
                <div class="mb-3">
                    <label class="form-label fw-semibold">ลิงก์วิดีโอผลงานละครสั้นฉบับสมบูรณ์ (YouTube / Google Drive / TikTok) <span class="text-danger">*</span></label>
                    <input type="url" id="pbl-s5-finalurl" class="form-control form-control-dark"
                           placeholder="https://www.youtube.com/watch?v=... หรือลิงก์ Google Drive"
                           value="${this.escapeAttr(d.finalVideoUrl || '')}">
                </div>
                <div class="mb-3">
                    <label class="form-label fw-semibold">สรุปสิ่งที่ได้เรียนรู้จากการทำโครงงาน <span class="text-danger">*</span></label>
                    <textarea id="pbl-s5-reflection" rows="4" class="form-control form-control-dark"
                              placeholder="สรุปผลการเรียนรู้จากการทำงานร่วมกันในกลุ่ม...">${this.escapeHtml(d.presentationReflection || '')}</textarea>
                </div>
            `;
        }
    }

    async handleCreateGroup(e) {
        e.preventDefault();
        const nameInput = document.getElementById('new-group-name-input');
        if (!nameInput) return;
        const cleanGroupName = nameInput.value.trim();
        if (!cleanGroupName) return;

        const confirmed = await this.showConfirmDialog(`ยืนยันการสร้างกลุ่ม "${cleanGroupName}" ใช่หรือไม่?`, 'ยืนยันการสร้างกลุ่ม');
        if (!confirmed) return;

        try {
            this.myGroup = await window.elawService.createGroup(cleanGroupName);
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast(`สร้างกลุ่ม "${this.myGroup.group_name}" บันทึกลง Supabase เรียบร้อยแล้ว!`, 'success');
            await this.showAlertDialog(`สร้างกลุ่ม "${this.myGroup.group_name}" เรียบร้อยแล้ว!`, 'success', 'สร้างกลุ่มสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'แจ้งเตือนระบบ');
        }
    }

    async handlePullSelectedClassmate() {
        const selectEl = document.getElementById('select-classmate-to-pull');
        if (!selectEl || !selectEl.value) {
            this.showToast('กรุณาเลือกรายชื่อเพื่อนที่ต้องการดึงเข้ากลุ่ม', 'warning');
            await this.showAlertDialog('กรุณาเลือกรายชื่อเพื่อนที่ต้องการดึงเข้ากลุ่ม', 'warning', 'ข้อมูลไม่ครบถ้วน');
            return;
        }
        try {
            const friendObj = JSON.parse(selectEl.value);
            const confirmed = await this.showConfirmDialog(`ต้องการดึง "${friendObj.full_name}" เข้ากลุ่ม "${this.myGroup?.group_name || ''}" ใช่หรือไม่?`, 'ยืนยันการดึงเพื่อนเข้ากลุ่ม');
            if (!confirmed) return;

            this.myGroup = await window.elawService.addFriendToMyGroup(friendObj);
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast(`ดึง ${friendObj.full_name} เข้ากลุ่ม "${this.myGroup.group_name}" เรียบร้อยแล้ว`, 'success');
            await this.showAlertDialog(`ดึง "${friendObj.full_name}" เข้ากลุ่ม "${this.myGroup.group_name}" เรียบร้อยแล้ว!`, 'success', 'เพิ่มสมาชิกสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'แจ้งเตือนระบบ');
        }
    }

    async handlePullCustomFriend() {
        const nameEl = document.getElementById('custom-friend-name');
        const emailEl = document.getElementById('custom-friend-email');
        const full_name = nameEl?.value.trim() || '';
        const email = emailEl?.value.trim() || '';
        if (!full_name || !email) {
            this.showToast('กรุณากรอกทั้งชื่อและอีเมล Gmail ของเพื่อน', 'warning');
            await this.showAlertDialog('กรุณากรอกทั้งชื่อและอีเมล Gmail ของเพื่อน', 'warning', 'ข้อมูลไม่ครบถ้วน');
            return;
        }
        const confirmed = await this.showConfirmDialog(`ต้องการดึง "${full_name} (${email})" เข้ากลุ่ม "${this.myGroup?.group_name || ''}" ใช่หรือไม่?`, 'ยืนยันการดึงเพื่อนเข้ากลุ่ม');
        if (!confirmed) return;

        try {
            this.myGroup = await window.elawService.addFriendToMyGroup({ full_name, email });
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast(`ดึง ${full_name} เข้ากลุ่ม "${this.myGroup.group_name}" เรียบร้อยแล้ว`, 'success');
            await this.showAlertDialog(`ดึง "${full_name}" เข้ากลุ่ม "${this.myGroup.group_name}" เรียบร้อยแล้ว!`, 'success', 'เพิ่มสมาชิกสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'แจ้งเตือนระบบ');
        }
    }

    async handleLeaveGroup() {
        const grpName = this.myGroup?.group_name || 'กลุ่มของคุณ';
        const confirmed = await this.showConfirmDialog(`คุณต้องการออกจากกลุ่ม "${grpName}" ใช่หรือไม่?`, 'ยืนยันการออกจากกลุ่ม');
        if (!confirmed) return;

        try {
            await window.elawService.leaveMyGroup();
            this.myGroup = null;
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast(`ออกจากกลุ่ม "${grpName}" เรียบร้อยแล้ว`, 'info');
            await this.showAlertDialog(`ออกจากกลุ่ม "${grpName}" เรียบร้อยแล้ว`, 'info', 'ออกจากกลุ่มสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'ไม่สามารถออกจากกลุ่มได้');
        }
    }

    async handleRemoveMember(memberEmail) {
        const confirmed = await this.showConfirmDialog(`ต้องการนำสมาชิก ${memberEmail} ออกจากกลุ่มใช่หรือไม่?`, 'ยืนยันการนำสมาชิกออก');
        if (!confirmed) return;
        try {
            this.myGroup = await window.elawService.removeMemberFromMyGroup(memberEmail);
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast('อัปเดตรายชื่อสมาชิกในกลุ่มเรียบร้อยแล้ว', 'info');
            await this.showAlertDialog('อัปเดตรายชื่อสมาชิกในกลุ่มเรียบร้อยแล้ว', 'info', 'อัปเดตสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'แจ้งเตือนระบบ');
        }
    }

    async selectPblStep(stepNum) {
        this.activePblStep = stepNum;
        await this.renderTeamAndPblSection();
    }

    isStepCompleted(grp, stepNum) {
        if (!grp) return false;
        if (stepNum === 1) return Boolean(grp.step1_topic?.dramaTitle && grp.step1_topic?.legalSections);
        if (stepNum === 2) return Boolean(grp.step2_plan?.scriptOutline);
        if (stepNum === 3) return Boolean(grp.step3_execution?.productionLog);
        if (stepNum === 4) return Boolean(grp.step4_conclusion?.legalFactCheck);
        if (stepNum === 5) return Boolean(grp.step5_presentation?.finalVideoUrl);
        return false;
    }

    async saveCurrentPblStep(stepNum) {
        if (!window.elawService.currentUser) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนบันทึกงานโครงงาน', 'warning');
            await this.showAlertDialog('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนบันทึกงานโครงงาน', 'warning', 'จำเป็นต้องเข้าสู่ระบบ');
            return false;
        }
        if (!this.myGroup || !window.elawService.isMemberOfGroup(this.myGroup)) {
            this.showToast('คุณไม่มีสิทธิ์แก้ไขข้อมูลของกลุ่มนี้', 'warning');
            await this.showAlertDialog('คุณไม่มีสิทธิ์แก้ไขข้อมูลของกลุ่มนี้', 'warning', 'ไม่มีสิทธิ์เข้าถึง');
            return false;
        }
        const grp = this.myGroup;

        if (stepNum === 1) {
            grp.step1_topic = {
                dramaTitle: document.getElementById('pbl-s1-title')?.value.trim() || '',
                problemSummary: document.getElementById('pbl-s1-problem')?.value.trim() || '',
                legalSections: document.getElementById('pbl-s1-sections')?.value.trim() || ''
            };
        } else if (stepNum === 2) {
            grp.step2_plan = {
                characters: document.getElementById('pbl-s2-characters')?.value.trim() || '',
                scriptOutline: document.getElementById('pbl-s2-script')?.value.trim() || ''
            };
        } else if (stepNum === 3) {
            grp.step3_execution = {
                productionLog: document.getElementById('pbl-s3-log')?.value.trim() || '',
                mediaDraftUrl: document.getElementById('pbl-s3-drafturl')?.value.trim() || ''
            };
        } else if (stepNum === 4) {
            grp.step4_conclusion = {
                legalFactCheck: document.getElementById('pbl-s4-factcheck')?.value.trim() || '',
                ethicalTakeaway: document.getElementById('pbl-s4-ethics')?.value.trim() || ''
            };
        } else if (stepNum === 5) {
            grp.step5_presentation = {
                ...(grp.step5_presentation || {}),
                finalVideoUrl: document.getElementById('pbl-s5-finalurl')?.value.trim() || '',
                presentationReflection: document.getElementById('pbl-s5-reflection')?.value.trim() || ''
            };
            if (grp.step5_presentation.finalVideoUrl) grp.status = 'submitted';
        }

        let highest = 1;
        for (let s = 1; s <= 5; s++) {
            if (this.isStepCompleted(grp, s)) highest = Math.min(5, s + 1);
        }
        grp.current_step = Math.max(grp.current_step || 1, highest);

        try {
            this.myGroup = await window.elawService.savePblProject(grp);
            await window.elawService.logAction('pbl_step_save', `กลุ่ม "${grp.group_name}" บันทึกงานขั้นที่ ${stepNum}`);
            await this.renderTeamAndPblSection();
            await this.renderPblSharedBoard();
            this.showToast(`บันทึกงานขั้นที่ ${stepNum} ลง Supabase เรียบร้อยแล้ว`, 'success');
            await this.showAlertDialog(`บันทึกงานขั้นที่ ${stepNum} ของกลุ่ม "${grp.group_name}" เรียบร้อยแล้ว!`, 'success', 'บันทึกข้อมูลสำเร็จ');
            return true;
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'เกิดข้อผิดพลาด');
            return false;
        }
    }

    async saveAndNextPblStep(stepNum) {
        const ok = await this.saveCurrentPblStep(stepNum);
        if (ok && stepNum < 5) {
            this.activePblStep = stepNum + 1;
            await this.renderTeamAndPblSection();
        }
    }

    // ========================================================================
    // หน้ากระดานโครงงานสไตล์ Padlet (Wall & 5-Step Shelf + กดหัวใจ & คอมเมนต์)
    // ========================================================================
    setPadletViewMode(mode) {
        this.padletViewMode = mode;
        const wallBtn = document.getElementById('btn-padlet-mode-wall');
        const shelfBtn = document.getElementById('btn-padlet-mode-shelf');
        if (wallBtn) wallBtn.className = mode === 'wall' ? 'btn btn-netflix-red' : 'btn btn-netflix-secondary';
        if (shelfBtn) shelfBtn.className = mode === 'shelf' ? 'btn btn-netflix-red' : 'btn btn-netflix-secondary';
        this.renderPblSharedBoard();
    }

    async jumpToPblStep(stepNum) {
        this.activePblStep = stepNum;
        await this.switchView('pbl');
    }

    getPadletMeta(grp, index = 0) {
        const themes = ['crimson', 'sky', 'amber', 'emerald', 'violet', 'rose'];
        const raw = grp?.step5_presentation?._padlet || {};
        return {
            color: raw.color || themes[index % themes.length],
            likes: Array.isArray(raw.likes) ? raw.likes : [],
            comments: Array.isArray(raw.comments) ? raw.comments : []
        };
    }

    extractYoutubeThumb(url) {
        if (!url) return null;
        const match = String(url).match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
        return match ? `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg` : null;
    }

    async togglePadletLike(groupId) {
        const userEmail = window.elawService.currentUser?.email?.toLowerCase();
        if (!userEmail) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนกดหัวใจให้ผลงานเพื่อน', 'warning');
            await this.showAlertDialog('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนกดหัวใจให้ผลงานเพื่อน', 'warning', 'จำเป็นต้องเข้าสู่ระบบ');
            return;
        }

        const allGroups = await window.elawService.getAllPblProjects();
        const grp = allGroups.find(g => g.id === groupId);
        if (!grp) return;

        const meta = this.getPadletMeta(grp);
        const idx = meta.likes.indexOf(userEmail);
        const wasLiked = idx >= 0;
        if (wasLiked) {
            meta.likes.splice(idx, 1);
        } else {
            meta.likes.push(userEmail);
        }

        grp.step5_presentation = {
            ...(grp.step5_presentation || {}),
            _padlet: meta
        };

        await window.elawService.savePblProject(grp);
        await this.renderPblSharedBoard();
        await this.showAlertDialog(
            wasLiked ? `ยกเลิกการกดถูกใจกลุ่ม "${grp.group_name}" แล้ว` : `กดถูกใจผลงานกลุ่ม "${grp.group_name}" เรียบร้อยแล้ว!`,
            wasLiked ? 'info' : 'success',
            wasLiked ? 'ยกเลิกถูกใจ' : 'ถูกใจผลงาน'
        );
    }

    async setPadletCardColor(groupId, colorKey) {
        if (!window.elawService.currentUser) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบก่อนเปลี่ยนสีการ์ด', 'warning');
            await this.showAlertDialog('กรุณาเข้าสู่ระบบก่อนเปลี่ยนสีการ์ด', 'warning', 'จำเป็นต้องเข้าสู่ระบบ');
            return;
        }
        const allGroups = await window.elawService.getAllPblProjects();
        const grp = allGroups.find(g => g.id === groupId);
        if (!grp) return;

        if (!window.elawService.isMemberOfGroup(grp)) {
            this.showToast('เฉพาะสมาชิกในกลุ่มหรือครูผู้สอนเท่านั้นที่เปลี่ยนสีการ์ดของกลุ่มนี้ได้', 'warning');
            await this.showAlertDialog('เฉพาะสมาชิกในกลุ่มหรือครูผู้สอนเท่านั้นที่เปลี่ยนสีการ์ดของกลุ่มนี้ได้', 'warning', 'ไม่มีสิทธิ์เปลี่ยนสี');
            return;
        }

        const meta = this.getPadletMeta(grp);
        meta.color = colorKey;
        grp.step5_presentation = {
            ...(grp.step5_presentation || {}),
            _padlet: meta
        };

        await window.elawService.savePblProject(grp);
        await this.renderPblSharedBoard();
        this.showToast(`เปลี่ยนสีการ์ดของกลุ่ม "${grp.group_name}" เรียบร้อยแล้ว`, 'success');
        await this.showAlertDialog(`เปลี่ยนสีการ์ดของกลุ่ม "${grp.group_name}" เรียบร้อยแล้ว!`, 'success', 'เปลี่ยนสีการ์ดสำเร็จ');
    }

    async submitPadletComment(e, groupId) {
        e.preventDefault();
        const user = window.elawService.currentUser;
        if (!user) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนแสดงความคิดเห็นบนกระดาน', 'warning');
            await this.showAlertDialog('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนแสดงความคิดเห็นบนกระดาน', 'warning', 'จำเป็นต้องเข้าสู่ระบบ');
            return;
        }

        const inputEl = document.getElementById(`padlet-comment-input-${groupId}`);
        const text = (inputEl?.value || '').trim();
        if (!text) return;

        const allGroups = await window.elawService.getAllPblProjects();
        const grp = allGroups.find(g => g.id === groupId);
        if (!grp) return;

        const meta = this.getPadletMeta(grp);
        meta.comments.push({
            id: 'cmt_' + Date.now(),
            authorName: user.full_name,
            authorEmail: user.email,
            authorRole: user.role || 'student',
            text,
            createdAt: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
        });

        grp.step5_presentation = {
            ...(grp.step5_presentation || {}),
            _padlet: meta
        };

        await window.elawService.savePblProject(grp);
        await window.elawService.logAction('padlet_comment', `คอมเมนต์ผลงานกลุ่ม "${grp.group_name}": ${text}`);
        await this.renderPblSharedBoard();
        this.showToast('โพสต์ความคิดเห็นบนกระดานเรียบร้อย', 'success');
        await this.showAlertDialog(`โพสต์ความคิดเห็นไปยังกลุ่ม "${grp.group_name}" เรียบร้อยแล้ว!`, 'success', 'โพสต์ความคิดเห็นสำเร็จ');
    }

    async renderPblSharedBoard() {
        const boardContainer = document.getElementById('pbl-shared-board-container');
        if (!boardContainer) return;

        const allGroups = await window.elawService.getAllPblProjects();
        const countBadge = document.getElementById('padlet-group-count-badge');
        if (countBadge) countBadge.textContent = `${allGroups.length} กลุ่ม`;

        const keyword = (document.getElementById('padlet-search-input')?.value || '').trim().toLowerCase();
        const filteredGroups = allGroups.filter(grp => {
            if (!keyword) return true;
            const hay = [
                grp.group_name,
                grp.step1_topic?.dramaTitle,
                grp.step1_topic?.legalSections,
                grp.step1_topic?.problemSummary,
                ...(grp.members_list || []).map(m => m.full_name)
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(keyword);
        });

        if (filteredGroups.length === 0) {
            boardContainer.innerHTML = `
                <div class="text-center py-5 text-secondary">
                    <div class="padlet-brand-icon mx-auto mb-3" style="width:64px;height:64px;font-size:2rem;">
                        <i class="bi bi-pin-angle-fill"></i>
                    </div>
                    <h4 class="text-white fw-bold">${allGroups.length === 0 ? 'กระดาน Padlet ยังว่างอยู่' : 'ไม่พบกลุ่มที่ค้นหา'}</h4>
                    <p class="small mb-4">มาร่วมปักหมุดโพสต์ไอเดียละครสั้นและผลงานโครงงานกลุ่มของคุณบนกระดานกันเลย!</p>
                    <button class="btn btn-padlet-post px-4 py-2 fw-semibold" onclick="window.elawApp.switchView('pbl')">
                        <i class="bi bi-plus-lg me-1"></i> ปักหมุดสร้างกลุ่มและโพสต์งานแรก
                    </button>
                </div>
            `;
            return;
        }

        // โหมดที่ 2: มุมมอง Padlet Shelf (5 คอลัมน์ตามขั้นตอน PBL)
        if (this.padletViewMode === 'shelf') {
            this.renderPadletShelfMode(boardContainer, filteredGroups);
            return;
        }

        // โหมดที่ 1 (ค่าเริ่มต้น): มุมมองกระดานรวม Padlet Wall
        const myEmail = window.elawService.currentUser?.email?.toLowerCase();
        const colorOptions = [
            { key: 'crimson', hex: '#ff2a6d' },
            { key: 'sky', hex: '#00d2ff' },
            { key: 'amber', hex: '#ffd200' },
            { key: 'emerald', hex: '#38ef7d' },
            { key: 'violet', hex: '#8e2de2' },
            { key: 'rose', hex: '#ff758c' }
        ];

        boardContainer.innerHTML = `
            <div class="row g-4">
                ${filteredGroups.map((grp, idx) => {
            const members = grp.members_list || [];
            const completedCount = [1, 2, 3, 4, 5].filter(s => this.isStepCompleted(grp, s)).length;
            const meta = this.getPadletMeta(grp, idx);
            const isLiked = myEmail && meta.likes.includes(myEmail);
            const videoUrl = grp.step5_presentation?.finalVideoUrl || grp.step3_execution?.mediaDraftUrl || '';
            const ytThumb = this.extractYoutubeThumb(videoUrl);

            return `
                        <div class="col-12 col-md-6 col-xl-4">
                            <div class="padlet-card padlet-theme-${this.escapeAttr(meta.color)}">
                                <div class="padlet-card-top-bar"></div>
                                <div class="padlet-card-body">
                                    <!-- หัวการ์ด: หมุดปัก + ชื่อกลุ่ม + ตัวเลือกสีการ์ด -->
                                    <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
                                        <div>
                                            <div class="d-flex align-items-center gap-2 mb-1">
                                                <span class="badge bg-danger bg-opacity-75"><i class="bi bi-pin-angle-fill me-1"></i>กลุ่มโครงงาน</span>
                                                <span class="badge ${completedCount === 5 ? 'bg-success' : 'bg-dark border border-secondary'}">
                                                    ${completedCount}/5 ขั้นตอน
                                                </span>
                                                ${grp.total_rubric_score > 0 ? `
                                                    <span class="badge bg-warning text-dark fw-bold">
                                                        <i class="bi bi-award-fill me-1"></i>${grp.total_rubric_score}/20
                                                    </span>
                                                ` : ''}
                                            </div>
                                            <h4 class="fw-bold text-white mb-0">${this.escapeHtml(grp.group_name)}</h4>
                                        </div>

                                        <!-- ปุ่มเปลี่ยนสีการ์ดสไตล์ Padlet -->
                                        <div class="padlet-color-picker" title="เปลี่ยนสีการ์ด">
                                            ${colorOptions.map(c => `
                                                <span class="padlet-color-dot ${meta.color === c.key ? 'active' : ''}"
                                                    style="background:${c.hex};"
                                                    onclick="window.elawApp.setPadletCardColor('${this.escapeAttr(grp.id)}', '${c.key}')"></span>
                                            `).join('')}
                                        </div>
                                    </div>

                                    <!-- รายชื่อสมาชิก -->
                                    <div class="d-flex flex-wrap gap-1 mb-3">
                                        ${members.map(m => `
                                            <span class="badge bg-dark border border-secondary fw-normal text-light">
                                                <i class="bi bi-person-circle text-danger me-1"></i>${this.escapeHtml(m.full_name)}
                                            </span>
                                        `).join('')}
                                    </div>

                                    <!-- พรีวิวคลิปวิดีโอบนการ์ด (ถ้ามีลิงก์ที่ปลอดภัย) -->
                                    ${this.sanitizeUrl(videoUrl) ? `
                                        <div class="padlet-media-preview">
                                            ${ytThumb ? `
                                                <img src="${this.escapeAttr(this.sanitizeUrl(ytThumb))}" alt="Video Thumbnail" loading="lazy">
                                                <a href="${this.escapeAttr(this.sanitizeUrl(videoUrl))}" target="_blank" rel="noopener noreferrer" class="padlet-media-play-badge" title="คลิกเพื่อเล่นวิดีโอผลงาน">
                                                    <i class="bi bi-play-circle-fill"></i>
                                                </a>
                                            ` : `
                                                <div class="p-3 d-flex align-items-center justify-content-between">
                                                    <div class="small text-light text-truncate me-2">
                                                        <i class="bi bi-camera-reels-fill text-danger me-2"></i>แนบลิงก์วิดีโอผลงานแล้ว
                                                    </div>
                                                    <a href="${this.escapeAttr(this.sanitizeUrl(videoUrl))}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-netflix-red text-nowrap">
                                                        <i class="bi bi-play-fill"></i> เปิดดูคลิป
                                                    </a>
                                                </div>
                                            `}
                                        </div>
                                    ` : ''}

                                    <!-- เนื้อหาโน้ตบนกระดาน Padlet -->
                                    <div class="p-3 rounded-3 bg-black bg-opacity-50 border border-secondary border-opacity-25 mb-3 flex-grow-1">
                                        <div class="mb-2">
                                            <span class="badge bg-danger bg-opacity-25 text-danger border border-danger border-opacity-25 mb-1">ขั้นที่ 1 • ชื่อเรื่องละครสั้น</span>
                                            <div class="fw-bold text-white fs-6">${this.escapeHtml(grp.step1_topic?.dramaTitle || 'กำลังระดมสมองตั้งชื่อเรื่อง...')}</div>
                                        </div>
                                        <div class="mb-2">
                                            <span class="text-secondary small"><i class="bi bi-journal-bookmark-fill text-info me-1"></i>ข้อกฎหมายที่เกี่ยวข้อง:</span>
                                            <div class="small text-info fw-semibold">${this.escapeHtml(grp.step1_topic?.legalSections || '-')}</div>
                                        </div>
                                        ${grp.step2_plan?.scriptOutline ? `
                                            <div class="mb-2 pt-2 border-top border-secondary border-opacity-25">
                                                <span class="text-secondary small"><i class="bi bi-film text-warning me-1"></i>โครงเรื่องย่อ:</span>
                                                <div class="small text-light" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">
                                                    ${this.escapeHtml(grp.step2_plan.scriptOutline)}
                                                </div>
                                            </div>
                                        ` : ''}
                                        ${grp.step4_conclusion?.ethicalTakeaway ? `
                                            <div class="pt-2 border-top border-secondary border-opacity-25">
                                                <span class="text-secondary small"><i class="bi bi-lightbulb-fill text-success me-1"></i>ข้อคิดเตือนใจ:</span>
                                                <div class="small text-light fst-italic">"${this.escapeHtml(grp.step4_conclusion.ethicalTakeaway)}"</div>
                                            </div>
                                        ` : ''}
                                    </div>

                                    <!-- แถบสถานะ 5 ขั้นตอน -->
                                    <div class="board-step-pills mb-3">
                                        ${window.ELAW_DATA.pblSteps.map(st => {
                const done = this.isStepCompleted(grp, st.step);
                return `
                                                <div class="board-step-pill ${done ? 'done' : ''}" title="${this.escapeAttr(st.title)}">
                                                    <div>ขั้น ${st.step}</div>
                                                    <i class="bi ${done ? 'bi-check-circle-fill text-success' : 'bi-circle'}"></i>
                                                </div>
                                            `;
            }).join('')}
                                    </div>

                                    ${grp.teacher_feedback ? `
                                        <div class="alert alert-dark border-warning py-2 px-3 mb-2 small">
                                            <strong class="text-warning"><i class="bi bi-mortarboard-fill me-1"></i>ข้อเสนอแนะจากครู:</strong>
                                            <div class="text-light mt-1">${this.escapeHtml(grp.teacher_feedback)}</div>
                                        </div>
                                    ` : ''}

                                    <button class="btn btn-sm btn-outline-light w-100 mt-auto" onclick="window.elawApp.openGroupDetailModal('${this.escapeAttr(grp.id)}')">
                                        <i class="bi bi-arrows-angle-expand me-1"></i> เปิดอ่านรายละเอียดครบทั้ง 5 ขั้นตอน
                                    </button>
                                </div>

                                <!-- ส่วนท้ายการ์ดสไตล์ Padlet: ปุ่มกดหัวใจ ❤️ และกล่องคอมเมนต์ 💬 -->
                                <div class="padlet-card-footer">
                                    <div class="d-flex justify-content-between align-items-center">
                                        <button type="button" class="btn-padlet-like ${isLiked ? 'liked' : ''}" onclick="window.elawApp.togglePadletLike('${this.escapeAttr(grp.id)}')">
                                            <i class="bi ${isLiked ? 'bi-heart-fill text-danger' : 'bi-heart'}"></i>
                                            <span>${meta.likes.length} ถูกใจ</span>
                                        </button>
                                        <span class="small text-secondary">
                                            <i class="bi bi-chat-dots me-1"></i>${meta.comments.length} ความคิดเห็น
                                        </span>
                                    </div>

                                    <!-- รายการคอมเมนต์ -->
                                    ${meta.comments.length > 0 ? `
                                        <div class="padlet-comments-list">
                                            ${meta.comments.map(c => `
                                                <div class="padlet-comment-item">
                                                    <div class="d-flex justify-content-between align-items-center">
                                                        <span class="fw-bold ${c.authorRole === 'teacher' ? 'text-warning' : 'text-info'}">
                                                            ${this.escapeHtml(c.authorName)}
                                                            ${c.authorRole === 'teacher' ? '<span class="badge bg-warning text-dark ms-1" style="font-size:0.65rem;">ครูผู้สอน</span>' : ''}
                                                        </span>
                                                        <span class="text-secondary" style="font-size:0.7rem;">${this.escapeHtml(c.createdAt || '')}</span>
                                                    </div>
                                                    <div class="text-light mt-1">${this.escapeHtml(c.text)}</div>
                                                </div>
                                            `).join('')}
                                        </div>
                                    ` : ''}

                                    <!-- ช่องพิมพ์คอมเมนต์เหมือน Padlet -->
                                    <form class="mt-2 d-flex gap-1" onsubmit="window.elawApp.submitPadletComment(event, '${this.escapeAttr(grp.id)}')">
                                        <input type="text" id="padlet-comment-input-${this.escapeAttr(grp.id)}"
                                            class="form-control form-control-sm bg-dark text-white border-secondary rounded-pill px-3"
                                            placeholder="เพิ่มความคิดเห็นให้กลุ่มนี้...">
                                        <button type="submit" class="btn btn-sm btn-netflix-red rounded-circle d-flex align-items-center justify-content-center" style="width:32px;height:32px;flex-shrink:0;" title="ส่งความคิดเห็น">
                                            <i class="bi bi-send-fill" style="font-size:0.75rem;"></i>
                                        </button>
                                    </form>
                                </div>
                            </div>
                        </div>
                    `;
        }).join('')}
            </div>
        `;
    }

    // มุมมอง Padlet Shelf: แบ่งเป็น 5 คอลัมน์ตามขั้นตอน PBL (1-5)
    renderPadletShelfMode(boardContainer, groups) {
        const stepsMeta = [
            { step: 1, title: 'ขั้นที่ 1: การระบุหัวข้อ', icon: 'bi-bullseye', color: '#ff2a6d' },
            { step: 2, title: 'ขั้นที่ 2: การวางแผน', icon: 'bi-diagram-3-fill', color: '#00d2ff' },
            { step: 3, title: 'ขั้นที่ 3: การลงมือปฏิบัติ', icon: 'bi-camera-reels-fill', color: '#ffd200' },
            { step: 4, title: 'ขั้นที่ 4: การสรุปผล', icon: 'bi-clipboard2-check-fill', color: '#38ef7d' },
            { step: 5, title: 'ขั้นที่ 5: การนำเสนอผลงาน', icon: 'bi-trophy-fill', color: '#ff758c' }
        ];

        boardContainer.innerHTML = `
            <div class="padlet-shelf-wrapper">
                ${stepsMeta.map(st => {
            return `
                        <div class="padlet-shelf-column">
                            <div class="padlet-shelf-header" style="border-bottom-color: ${st.color};">
                                <div class="d-flex justify-content-between align-items-center mb-2">
                                    <h6 class="fw-bold text-white mb-0">
                                        <i class="bi ${st.icon} me-1" style="color:${st.color};"></i>${st.title}
                                    </h6>
                                    <span class="badge bg-dark border border-secondary">
                                        ${groups.filter(g => this.isStepCompleted(g, st.step)).length}/${groups.length}
                                    </span>
                                </div>
                                <button class="btn btn-sm btn-outline-secondary text-light w-100 py-1" onclick="window.elawApp.jumpToPblStep(${st.step})">
                                    <i class="bi bi-plus-lg me-1"></i> โพสต์/อัปเดตงานขั้นที่ ${st.step}
                                </button>
                            </div>

                            <div class="padlet-shelf-cards">
                                ${groups.map(grp => {
                const done = this.isStepCompleted(grp, st.step);
                let bodyHtml = '';
                if (st.step === 1) {
                    bodyHtml = `
                                            <div class="fw-semibold text-white mb-1">${this.escapeHtml(grp.step1_topic?.dramaTitle || 'ยังไม่ได้ระบุชื่อเรื่อง')}</div>
                                            <div class="small text-info mb-1">${this.escapeHtml(grp.step1_topic?.legalSections || '-')}</div>
                                            <div class="small text-secondary">${this.escapeHtml(grp.step1_topic?.problemSummary || '')}</div>
                                        `;
                } else if (st.step === 2) {
                    bodyHtml = `
                                            <div class="small text-warning mb-1"><strong>ตัวละคร:</strong> ${this.escapeHtml(grp.step2_plan?.characters || '-')}</div>
                                            <div class="small text-light">${this.escapeHtml(grp.step2_plan?.scriptOutline || 'ยังไม่ได้วางแผนบทละคร')}</div>
                                        `;
                } else if (st.step === 3) {
                    bodyHtml = `
                                            <div class="small text-light mb-2">${this.escapeHtml(grp.step3_execution?.productionLog || 'ยังไม่มีบันทึกการถ่ายทำ')}</div>
                                            ${this.sanitizeUrl(grp.step3_execution?.mediaDraftUrl) ? `
                                                <a href="${this.escapeAttr(this.sanitizeUrl(grp.step3_execution.mediaDraftUrl))}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-outline-info btn-sm py-0 px-2">
                                                    <i class="bi bi-link-45deg"></i> ดูไฟล์ร่าง
                                                </a>
                                            ` : ''}
                                        `;
                } else if (st.step === 4) {
                    bodyHtml = `
                                            <div class="small text-light mb-1"><strong>สรุปข้อกฎหมาย:</strong> ${this.escapeHtml(grp.step4_conclusion?.legalFactCheck || '-')}</div>
                                            <div class="small text-success fst-italic">${this.escapeHtml(grp.step4_conclusion?.ethicalTakeaway || '')}</div>
                                        `;
                } else if (st.step === 5) {
                    bodyHtml = `
                                            <div class="small text-light mb-2">${this.escapeHtml(grp.step5_presentation?.presentationReflection || 'รอส่งผลงานฉบับสมบูรณ์')}</div>
                                            ${this.sanitizeUrl(grp.step5_presentation?.finalVideoUrl) ? `
                                                <a href="${this.escapeAttr(this.sanitizeUrl(grp.step5_presentation.finalVideoUrl))}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-netflix-red w-100 py-1">
                                                    <i class="bi bi-play-circle-fill me-1"></i> เปิดดูวิดีโอผลงาน
                                                </a>
                                            ` : ''}
                                        `;
                }

                return `
                                        <div class="padlet-mini-note" onclick="window.elawApp.openGroupDetailModal('${this.escapeAttr(grp.id)}')" style="cursor:pointer;">
                                            <div class="d-flex justify-content-between align-items-center mb-2">
                                                <span class="badge bg-dark border border-secondary text-white">
                                                    <i class="bi bi-people-fill text-danger me-1"></i>${this.escapeHtml(grp.group_name)}
                                                </span>
                                                <i class="bi ${done ? 'bi-check-circle-fill text-success' : 'bi-clock-history text-secondary'}"></i>
                                            </div>
                                            ${bodyHtml}
                                        </div>
                                    `;
            }).join('')}
                            </div>
                        </div>
                    `;
        }).join('')}
            </div>
        `;
    }

    async openGroupDetailModal(groupId) {
        const allGroups = await window.elawService.getAllPblProjects();
        const grp = allGroups.find(g => g.id === groupId);
        if (!grp) return;

        document.getElementById('group-detail-modal-title').textContent = `กลุ่ม: ${grp.group_name}`;
        const members = (grp.members_list || []).map(m => m.full_name).join(', ');

        document.getElementById('group-detail-modal-body').innerHTML = `
            <div class="mb-3">
                <span class="text-secondary small">สมาชิกในกลุ่ม:</span>
                <div class="fw-semibold">${this.escapeHtml(members || '-')}</div>
            </div>
            <div class="list-group list-group-flush">
                <div class="list-group-item bg-dark text-light border-secondary px-0">
                    <h6 class="text-danger fw-bold mb-1">ขั้นที่ 1: การระบุหัวข้อ</h6>
                    <div><strong>ชื่อเรื่อง:</strong> ${this.escapeHtml(grp.step1_topic?.dramaTitle || '-')}</div>
                    <div><strong>ปัญหา:</strong> ${this.escapeHtml(grp.step1_topic?.problemSummary || '-')}</div>
                    <div><strong>ข้อกฎหมาย:</strong> ${this.escapeHtml(grp.step1_topic?.legalSections || '-')}</div>
                </div>
                <div class="list-group-item bg-dark text-light border-secondary px-0">
                    <h6 class="text-danger fw-bold mb-1">ขั้นที่ 2: การวางแผน</h6>
                    <div><strong>ตัวละคร/หน้าที่:</strong> ${this.escapeHtml(grp.step2_plan?.characters || '-')}</div>
                    <div><strong>โครงเรื่อง:</strong> ${this.escapeHtml(grp.step2_plan?.scriptOutline || '-')}</div>
                </div>
                <div class="list-group-item bg-dark text-light border-secondary px-0">
                    <h6 class="text-danger fw-bold mb-1">ขั้นที่ 3: การลงมือปฏิบัติ</h6>
                    <div>${this.escapeHtml(grp.step3_execution?.productionLog || '-')}</div>
                </div>
                <div class="list-group-item bg-dark text-light border-secondary px-0">
                    <h6 class="text-danger fw-bold mb-1">ขั้นที่ 4: การสรุปผล</h6>
                    <div><strong>สรุปข้อกฎหมาย:</strong> ${this.escapeHtml(grp.step4_conclusion?.legalFactCheck || '-')}</div>
                    <div><strong>ข้อคิดเตือนใจ:</strong> ${this.escapeHtml(grp.step4_conclusion?.ethicalTakeaway || '-')}</div>
                </div>
                <div class="list-group-item bg-dark text-light border-secondary px-0">
                    <h6 class="text-danger fw-bold mb-1">ขั้นที่ 5: การนำเสนอผลงาน</h6>
                    <div><strong>สะท้อนคิด:</strong> ${this.escapeHtml(grp.step5_presentation?.presentationReflection || '-')}</div>
                    ${this.sanitizeUrl(grp.step5_presentation?.finalVideoUrl) ? `
                        <div class="mt-2">
                            <a href="${this.escapeAttr(this.sanitizeUrl(grp.step5_presentation.finalVideoUrl))}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-netflix-red">
                                <i class="bi bi-play-btn-fill me-1"></i> เปิดดูวิดีโอผลงานของกลุ่ม
                            </a>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;

        new bootstrap.Modal(document.getElementById('groupDetailModal')).show();
    }

    // ========================================================================
    // แบบทดสอบก่อนเรียน-หลังเรียน & แบบประเมินความพึงพอใจ
    // ========================================================================
    switchExamType(type) {
        this.activeExamType = type;
        this.examStartTime = Date.now();
        document.getElementById('btn-tab-pretest').className = type === 'pretest' ? 'btn btn-netflix-red' : 'btn btn-netflix-secondary';
        document.getElementById('btn-tab-posttest').className = type === 'posttest' ? 'btn btn-netflix-red' : 'btn btn-netflix-secondary';
        this.renderExamView();
    }

    async renderExamView() {
        const loginRequiredEl = document.getElementById('exam-login-required');
        const contentAreaEl = document.getElementById('exam-content-area');

        // ตรวจสอบว่าล็อกอินด้วย Gmail แล้วหรือไม่
        if (!window.elawService.currentUser) {
            if (loginRequiredEl) loginRequiredEl.classList.remove('d-none');
            if (contentAreaEl) contentAreaEl.classList.add('d-none');
            return;
        } else {
            if (loginRequiredEl) loginRequiredEl.classList.add('d-none');
            if (contentAreaEl) contentAreaEl.classList.remove('d-none');
        }

        const container = document.getElementById('exam-questions-container');
        if (!container) return;

        const allScores = await window.elawService.getAllExamScores();
        const myEmail = window.elawService.currentUser?.email;
        const myPretest = allScores.find(s => s.user_email === myEmail && s.exam_type === 'pretest');
        const myPosttest = allScores.find(s => s.user_email === myEmail && s.exam_type === 'posttest');

        const statusBanner = document.getElementById('exam-user-score-summary');
        if (statusBanner) {
            statusBanner.innerHTML = `
                <div class="row g-3 mb-4">
                    <div class="col-md-6">
                        <div class="elaw-panel d-flex justify-content-between align-items-center">
                            <div>
                                <div class="text-secondary small">คะแนนแบบทดสอบก่อนเรียน</div>
                                <h4 class="mb-0 mt-1">${myPretest ? `<span class="text-warning">${myPretest.score} / ${myPretest.total_questions} คะแนน</span>` : '<span class="text-muted">ยังไม่ได้ทำ</span>'}</h4>
                            </div>
                            <i class="bi bi-journal-text display-6 text-secondary"></i>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="elaw-panel d-flex justify-content-between align-items-center">
                            <div>
                                <div class="text-secondary small">คะแนนแบบทดสอบหลังเรียน</div>
                                <h4 class="mb-0 mt-1">${myPosttest ? `<span class="text-success">${myPosttest.score} / ${myPosttest.total_questions} คะแนน</span>` : '<span class="text-muted">ยังไม่ได้ทำ</span>'}</h4>
                            </div>
                            <i class="bi bi-trophy-fill display-6 text-danger"></i>
                        </div>
                    </div>
                </div>
            `;
        }

        const questions = window.ELAW_DATA.examQuestions;
        container.innerHTML = questions.map((q, idx) => `
            <div class="question-card">
                <div class="d-flex justify-content-between align-items-center mb-2">
                    <span class="badge bg-dark border border-secondary text-danger">ข้อที่ ${idx + 1}</span>
                    <span class="small text-secondary">${q.module}</span>
                </div>
                <h6 class="mb-3 lh-base">${q.question}</h6>
                <div>
                    ${q.options.map((opt, optIdx) => `
                        <div>
                            <input type="radio" class="btn-check option-input" name="exam_q_${q.id}" id="q_${q.id}_opt_${optIdx}" value="${optIdx}" required>
                            <label class="option-label" for="q_${q.id}_opt_${optIdx}">${opt}</label>
                        </div>
                    `).join('')}
                </div>
            </div>
        `).join('');
    }

    async submitExam(e) {
        e.preventDefault();
        if (!window.elawService.currentUser) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนส่งคำตอบ', 'warning');
            return;
        }

        const questions = window.ELAW_DATA.examQuestions;
        let score = 0;
        const answers = {};
        let unanswered = 0;

        questions.forEach(q => {
            const selected = document.querySelector(`input[name="exam_q_${q.id}"]:checked`);
            if (!selected) unanswered++;
            else {
                const val = Number(selected.value);
                answers[q.id] = val;
                if (val === q.correctIndex) score++;
            }
        });

        if (unanswered > 0) {
            this.showToast(`กรุณาตอบคำถามให้ครบทุกข้อ (เหลืออีก ${unanswered} ข้อ)`, 'warning');
            await this.showAlertDialog(`กรุณาตอบคำถามให้ครบทุกข้อ (เหลืออีก ${unanswered} ข้อ)`, 'warning', 'ยังตอบคำถามไม่ครบ');
            return;
        }

        const confirmed = await this.showConfirmDialog('ยืนยันการส่งคำตอบแบบทดสอบใช่หรือไม่?', 'ยืนยันการส่งคำตอบ');
        if (!confirmed) return;

        try {
            const durationSeconds = this.examStartTime ? Math.round((Date.now() - this.examStartTime) / 1000) : 300;
            await window.elawService.saveExamScore({
                examType: this.activeExamType,
                score,
                totalQuestions: questions.length,
                answers,
                durationSeconds
            });

            await this.renderExamView();
            window.scrollTo({ top: 0, behavior: 'smooth' });
            this.showToast(`บันทึกคะแนนลง Supabase สำเร็จ! คุณได้ ${score} / ${questions.length} คะแนน`, 'success');
            await this.showAlertDialog(`ส่งคำตอบสำเร็จ! คุณได้คะแนน ${score} / ${questions.length} คะแนน`, 'success', 'บันทึกคะแนนสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'เกิดข้อผิดพลาด');
        }
    }

    renderSurveyView() {
        const loginRequiredEl = document.getElementById('survey-login-required');
        const contentAreaEl = document.getElementById('survey-content-area');

        // ตรวจสอบว่าล็อกอินด้วย Gmail แล้วหรือไม่
        if (!window.elawService.currentUser) {
            if (loginRequiredEl) loginRequiredEl.classList.remove('d-none');
            if (contentAreaEl) contentAreaEl.classList.add('d-none');
            return;
        } else {
            if (loginRequiredEl) loginRequiredEl.classList.add('d-none');
            if (contentAreaEl) contentAreaEl.classList.remove('d-none');
        }

        const tbody = document.getElementById('survey-items-tbody');
        if (!tbody) return;

        tbody.innerHTML = window.ELAW_DATA.satisfactionItems.map(item => `
            <tr>
                <td>
                    <span class="badge bg-secondary bg-opacity-25 text-info mb-1">${item.category}</span>
                    <div>${item.text}</div>
                </td>
                ${[5, 4, 3, 2, 1].map(level => `
                    <td class="text-center align-middle">
                        <input class="form-check-input" type="radio" name="${item.id}" value="${level}" ${level === 5 ? 'checked' : ''} required>
                    </td>
                `).join('')}
            </tr>
        `).join('');
    }

    async submitSatisfactionSurvey(e) {
        e.preventDefault();
        if (!window.elawService.currentUser) {
            this.openLoginModal();
            this.showToast('กรุณาเข้าสู่ระบบด้วย Gmail ก่อนส่งแบบประเมิน', 'warning');
            return;
        }

        const items = window.ELAW_DATA.satisfactionItems;
        const ratings = {};
        let sum = 0;

        items.forEach(item => {
            const checked = document.querySelector(`input[name="${item.id}"]:checked`);
            const val = checked ? Number(checked.value) : 5;
            ratings[item.id] = val;
            sum += val;
        });

        const avg = (sum / items.length).toFixed(2);
        const suggestion = document.getElementById('survey-suggestion-input')?.value.trim() || '';

        const confirmed = await this.showConfirmDialog('ยืนยันการส่งแบบประเมินความพึงพอใจใช่หรือไม่?', 'ยืนยันการส่งแบบประเมิน');
        if (!confirmed) return;

        try {
            await window.elawService.saveSatisfactionSurvey({ ratings, averageScore: avg, suggestion });
            this.showToast('บันทึกแบบประเมินความพึงพอใจลง Supabase เรียบร้อยแล้ว', 'success');
            await this.showAlertDialog('ส่งแบบประเมินความพึงพอใจเรียบร้อยแล้ว ขอบคุณสำหรับความคิดเห็น!', 'success', 'บันทึกแบบประเมินสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'เกิดข้อผิดพลาด');
        }
    }

    // ========================================================================
    // หน้าสำหรับครูผู้สอนโดยเฉพาะ (teacher.html)
    // ========================================================================
    async renderTeacherPortal() {
        if (!this.ensureTeacherAccess()) return;
        const projects = await window.elawService.getAllPblProjects();
        const scores = await window.elawService.getAllExamScores();
        const surveys = await window.elawService.getAllSurveys();
        const logs = await window.elawService.getUserLogs();

        const totalGroupsEl = document.getElementById('teacher-stat-groups');
        if (totalGroupsEl) totalGroupsEl.textContent = `${projects.length} กลุ่ม`;

        const preList = scores.filter(s => s.exam_type === 'pretest');
        const postList = scores.filter(s => s.exam_type === 'posttest');
        const avgPre = preList.length ? (preList.reduce((a, b) => a + Number(b.score), 0) / preList.length).toFixed(2) : '0.00';
        const avgPost = postList.length ? (postList.reduce((a, b) => a + Number(b.score), 0) / postList.length).toFixed(2) : '0.00';
        const avgSurv = surveys.length ? (surveys.reduce((a, b) => a + Number(b.average_score), 0) / surveys.length).toFixed(2) : '0.00';

        const preEl = document.getElementById('teacher-stat-pretest');
        const postEl = document.getElementById('teacher-stat-posttest');
        const survEl = document.getElementById('teacher-stat-survey');
        if (preEl) preEl.textContent = `${avgPre} / 20 (${preList.length} คน)`;
        if (postEl) postEl.textContent = `${avgPost} / 20 (${postList.length} คน)`;
        if (survEl) survEl.textContent = `${avgSurv} / 5.00 (${surveys.length} คน)`;

        const pblTbody = document.getElementById('teacher-pbl-tbody');
        if (pblTbody) {
            pblTbody.innerHTML = projects.length > 0 ? projects.map(p => {
                const members = (p.members_list || []).map(m => m.full_name).join(', ');
                const doneSteps = [1, 2, 3, 4, 5].filter(s => this.isStepCompleted(p, s)).length;
                return `
                    <tr>
                        <td class="fw-bold text-white">${this.escapeHtml(p.group_name)}</td>
                        <td class="small text-secondary">${this.escapeHtml(members || '-')}</td>
                        <td class="small">${this.escapeHtml(p.step1_topic?.dramaTitle || '-')}</td>
                        <td class="small text-info">${this.escapeHtml(p.step1_topic?.legalSections || '-')}</td>
                        <td><span class="badge bg-dark border border-secondary">${doneSteps}/5 ขั้นตอน</span></td>
                        <td>
                            ${this.sanitizeUrl(p.step5_presentation?.finalVideoUrl) ? `
                                <a href="${this.escapeAttr(this.sanitizeUrl(p.step5_presentation.finalVideoUrl))}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline-danger">
                                    <i class="bi bi-play-fill"></i> ดูวิดีโอ
                                </a>
                            ` : '<span class="text-muted small">ยังไม่ส่งลิงก์</span>'}
                        </td>
                        <td>
                            <span class="badge ${p.total_rubric_score > 0 ? 'bg-success' : 'bg-warning text-dark'}">
                                ${p.total_rubric_score > 0 ? `${p.total_rubric_score} / 20` : 'รอตรวจ'}
                            </span>
                        </td>
                        <td>
                            <div class="d-flex gap-1">
                                <button class="btn btn-sm btn-outline-light" onclick="window.elawApp.openGroupDetailModal('${this.escapeAttr(p.id)}')">
                                    ดูงาน
                                </button>
                                <button class="btn btn-sm btn-netflix-red" onclick="window.elawApp.openRubricGradingModal('${this.escapeAttr(p.id)}')">
                                    ให้คะแนน
                                </button>
                            </div>
                        </td>
                    </tr>
                `;
            }).join('') : `<tr><td colspan="8" class="text-center text-secondary py-4">ยังไม่มีกลุ่มส่งโครงงานในฐานข้อมูล Supabase</td></tr>`;
        }

        this.teacherScoresCache = scores;
        this.renderTeacherScoresTable();

        const logsTbody = document.getElementById('teacher-logs-tbody');
        if (logsTbody) {
            const visibleLogs = logs.filter(l => !String(l.action_type || '').startsWith('SYSTEM_LESSONS_CATALOG'));
            logsTbody.innerHTML = visibleLogs.length > 0 ? visibleLogs.map(l => `
                <tr>
                    <td class="small text-secondary">${new Date(l.created_at).toLocaleString('th-TH')}</td>
                    <td class="small fw-semibold">${this.escapeHtml(l.user_name || '-')}</td>
                    <td class="small text-info">${this.escapeHtml(l.user_email || '-')}</td>
                    <td><span class="badge bg-dark border border-secondary">${this.escapeHtml(l.action_type)}</span></td>
                    <td class="small">${this.escapeHtml(l.action_detail || '')}</td>
                </tr>
            `).join('') : `<tr><td colspan="5" class="text-center text-secondary py-4">ยังไม่มีประวัติการใช้งานในฐานข้อมูล Supabase</td></tr>`;
        }

        this.renderTeacherLessonsManager();
    }

    // ========================================================================
    // ระบบจัดการบทเรียนสำหรับครูผู้สอน (เพิ่ม / แก้ไข / ลบบทเรียน)
    // ========================================================================
    renderTeacherLessonsManager() {
        if (!this.ensureTeacherAccess()) return;
        const container = document.getElementById('teacher-lessons-container');
        if (!container) return;

        const categories = window.ELAW_DATA.categories || [];
        let html = '';

        categories.forEach(cat => {
            const episodes = cat.episodes || [];
            html += `
                <div class="mb-4 p-3 rounded-3 bg-black bg-opacity-50 border border-secondary border-opacity-50">
                    <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3 pb-2 border-bottom border-secondary border-opacity-50">
                        <div>
                            <span class="badge bg-danger me-2">${this.escapeHtml(cat.code || '')}</span>
                            <span class="fw-bold text-white fs-5">${this.escapeHtml(cat.title)}</span>
                            <div class="small text-secondary mt-1">${this.escapeHtml(cat.description || '')}</div>
                        </div>
                        <button class="btn btn-sm btn-outline-danger text-nowrap" onclick="window.elawApp.openLessonFormModal('${this.escapeAttr(cat.id)}')">
                            <i class="bi bi-plus-lg me-1"></i> เพิ่มบทเรียนในหมวดนี้
                        </button>
                    </div>

                    ${episodes.length > 0 ? `
                        <div class="table-responsive">
                            <table class="table table-dark table-hover align-middle mb-0">
                                <thead>
                                    <tr class="text-secondary small">
                                        <th style="width: 110px;">หน้าปก</th>
                                        <th style="width: 90px;">ตอนที่</th>
                                        <th>ชื่อบทเรียน & สรุปย่อ</th>
                                        <th style="width: 150px;">มาตรา / เวลา</th>
                                        <th style="width: 160px;" class="text-end">จัดการ</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${episodes.map(ep => `
                                        <tr>
                                            <td>
                                                <img src="${this.escapeAttr(ep.thumbnail || 'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&w=400&q=80')}"
                                                    alt="Thumb" class="rounded border border-secondary" style="width:96px;height:54px;object-fit:cover;">
                                            </td>
                                            <td>
                                                <span class="badge bg-danger">${this.escapeHtml(ep.epNumber)}</span>
                                            </td>
                                            <td>
                                                <div class="fw-bold text-white">${this.escapeHtml(ep.title)}</div>
                                                <div class="small text-secondary text-truncate" style="max-width: 440px;">${this.escapeHtml(ep.summary || '')}</div>
                                            </td>
                                            <td>
                                                <div class="badge bg-dark border border-secondary text-info mb-1">${this.escapeHtml(ep.tag || '-')}</div>
                                                <div class="small text-secondary"><i class="bi bi-clock me-1"></i>${this.escapeHtml(ep.duration || '-')}</div>
                                            </td>
                                            <td class="text-end">
                                                <div class="d-inline-flex gap-1">
                                                    <button class="btn btn-sm btn-outline-info" onclick="window.elawApp.openLessonFormModal('${this.escapeAttr(cat.id)}', '${this.escapeAttr(ep.id)}')">
                                                        <i class="bi bi-pencil-square me-1"></i>แก้ไข
                                                    </button>
                                                    <button class="btn btn-sm btn-outline-danger" onclick="window.elawApp.deleteLesson('${this.escapeAttr(cat.id)}', '${this.escapeAttr(ep.id)}')">
                                                        <i class="bi bi-trash3-fill"></i> ลบ
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    ` : `
                        <div class="text-center text-secondary py-3 small">ยังไม่มีบทเรียนในหมวดหมู่นี้</div>
                    `}
                </div>
            `;
        });

        container.innerHTML = html;
    }

    normalizeYoutubeEmbedUrl(rawUrl) {
        const url = (rawUrl || '').trim();
        const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
        if (match) {
            return `https://www.youtube.com/embed/${match[1]}`;
        }
        return url;
    }

    insertLessonFormat(type) {
        const textarea = document.getElementById('lesson-full-content');
        if (!textarea) return;

        let snippet = '';
        if (type === 'heading') {
            snippet = '\n<h5>หัวข้อเนื้อหาสำคัญ</h5>\n<p>อธิบายรายละเอียดเนื้อหา...</p>\n';
        } else if (type === 'list') {
            snippet = '\n<ul>\n  <li>ประเด็นที่ 1: รายละเอียด...</li>\n  <li>ประเด็นที่ 2: รายละเอียด...</li>\n</ul>\n';
        } else if (type === 'lawbox') {
            snippet = '\n<div class="p-3 rounded bg-dark border border-danger my-2">\n  <strong class="text-danger">สรุปข้อกฎหมายและอัตราโทษ:</strong>\n  <div>ระบุมาตราและบทลงโทษ...</div>\n</div>\n';
        }

        const start = textarea.selectionStart || textarea.value.length;
        const end = textarea.selectionEnd || textarea.value.length;
        textarea.value = textarea.value.substring(0, start) + snippet + textarea.value.substring(end);
        textarea.focus();
    }

    openLessonFormModal(catId = '', epId = '') {
        if (!this.ensureTeacherAccess()) return;
        const categories = window.ELAW_DATA.categories || [];
        const catSelect = document.getElementById('lesson-category-id');
        if (!catSelect) return;

        catSelect.innerHTML = categories.map(c => `
            <option value="${this.escapeAttr(c.id)}">${this.escapeHtml(c.code ? `${c.code}: ${c.title}` : c.title)}</option>
        `).join('');

        const selectedCatId = catId || categories[0]?.id || 'cat-1';
        catSelect.value = selectedCatId;

        document.getElementById('lesson-edit-original-cat').value = epId ? selectedCatId : '';
        document.getElementById('lesson-edit-id').value = epId || '';

        if (epId) {
            // โหมดแก้ไขบทเรียนเดิม
            const found = this.findEpisodeById(epId);
            if (!found) return;
            const ep = found.episode;
            document.getElementById('lesson-modal-title').innerHTML = `<i class="bi bi-pencil-square text-info me-2"></i>แก้ไขบทเรียน: ${this.escapeHtml(ep.epNumber)} ${this.escapeHtml(ep.title)}`;
            catSelect.value = found.category.id;
            document.getElementById('lesson-ep-number').value = ep.epNumber || '';
            document.getElementById('lesson-duration').value = ep.duration || '15 นาที';
            document.getElementById('lesson-tag').value = ep.tag || '';
            document.getElementById('lesson-title').value = ep.title || '';
            document.getElementById('lesson-video-url').value = ep.videoUrl || '';
            document.getElementById('lesson-thumbnail').value = ep.thumbnail || '';
            document.getElementById('lesson-summary').value = ep.summary || '';
            document.getElementById('lesson-legal-sections').value = (ep.legalSections || []).join('\n');
            document.getElementById('lesson-takeaways').value = (ep.keyTakeaways || []).join('\n');
            document.getElementById('lesson-case-study').value = ep.caseStudy || '';
            document.getElementById('lesson-full-content').value = (ep.fullContent || '').trim();
        } else {
            // โหมดเพิ่มบทเรียนใหม่
            let totalEps = 0;
            categories.forEach(c => { totalEps += (c.episodes || []).length; });
            document.getElementById('lesson-modal-title').innerHTML = `<i class="bi bi-plus-circle-fill text-danger me-2"></i>เพิ่มบทเรียนใหม่`;
            document.getElementById('lesson-ep-number').value = `EP.${totalEps + 1}`;
            document.getElementById('lesson-duration').value = '15 นาที';
            document.getElementById('lesson-tag').value = '';
            document.getElementById('lesson-title').value = '';
            document.getElementById('lesson-video-url').value = '';
            document.getElementById('lesson-thumbnail').value = '';
            document.getElementById('lesson-summary').value = '';
            document.getElementById('lesson-legal-sections').value = '';
            document.getElementById('lesson-takeaways').value = '';
            document.getElementById('lesson-case-study').value = '';
            document.getElementById('lesson-full-content').value = '';
        }

        new bootstrap.Modal(document.getElementById('lessonFormModal')).show();
    }

    async saveLessonForm(e) {
        e.preventDefault();
        if (!this.ensureTeacherAccess()) return;
        const targetCatId = document.getElementById('lesson-category-id').value;
        const originalCatId = document.getElementById('lesson-edit-original-cat').value;
        const editEpId = document.getElementById('lesson-edit-id').value;

        const epNumber = document.getElementById('lesson-ep-number').value.trim();
        const duration = document.getElementById('lesson-duration').value.trim();
        const tag = document.getElementById('lesson-tag').value.trim();
        const title = document.getElementById('lesson-title').value.trim();
        const rawVideoUrl = document.getElementById('lesson-video-url').value.trim();
        const videoUrl = this.normalizeYoutubeEmbedUrl(rawVideoUrl);

        let thumbnail = document.getElementById('lesson-thumbnail').value.trim();
        if (!thumbnail) {
            thumbnail = this.extractYoutubeThumb(rawVideoUrl) || 'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&w=800&q=80';
        }

        const summary = document.getElementById('lesson-summary').value.trim();
        const legalSections = document.getElementById('lesson-legal-sections').value
            .split('\n').map(s => s.trim()).filter(Boolean);
        const keyTakeaways = document.getElementById('lesson-takeaways').value
            .split('\n').map(s => s.trim()).filter(Boolean);
        const caseStudy = document.getElementById('lesson-case-study').value.trim();
        const rawFullContent = document.getElementById('lesson-full-content').value.trim();
        const fullContent = rawFullContent.includes('<')
            ? rawFullContent
            : `<p>${rawFullContent.replace(/\n/g, '</p><p>')}</p>`;

        const episodeObj = {
            id: editEpId || ('ep-' + Date.now()),
            epNumber,
            title,
            duration,
            tag,
            thumbnail,
            videoUrl,
            summary,
            legalSections: legalSections.length > 0 ? legalSections : [tag],
            keyTakeaways: keyTakeaways.length > 0 ? keyTakeaways : [summary],
            caseStudy: caseStudy || '-',
            fullContent: fullContent || `<p>${this.escapeHtml(summary)}</p>`
        };

        const categories = window.ELAW_DATA.categories || [];
        if (editEpId && originalCatId) {
            const origCat = categories.find(c => c.id === originalCatId);
            if (origCat) {
                const idx = origCat.episodes.findIndex(ep => ep.id === editEpId);
                if (idx >= 0) {
                    if (originalCatId === targetCatId) {
                        origCat.episodes[idx] = episodeObj;
                    } else {
                        origCat.episodes.splice(idx, 1);
                        const newCat = categories.find(c => c.id === targetCatId);
                        if (newCat) newCat.episodes.push(episodeObj);
                    }
                }
            }
        } else {
            const targetCat = categories.find(c => c.id === targetCatId);
            if (targetCat) {
                targetCat.episodes.push(episodeObj);
            }
        }

        await window.elawService.saveLessonsCatalog(
            categories,
            `${editEpId ? 'แก้ไข' : 'เพิ่ม'}บทเรียน ${epNumber}: ${title}`
        );

        bootstrap.Modal.getInstance(document.getElementById('lessonFormModal'))?.hide();
        this.renderTeacherLessonsManager();
        this.showToast(`บันทึกบทเรียน "${epNumber}: ${title}" เรียบร้อยแล้ว`, 'success');
        await this.showAlertDialog(`บันทึกบทเรียน "${epNumber}: ${title}" เรียบร้อยแล้ว!`, 'success', 'บันทึกบทเรียนสำเร็จ');
    }

    async deleteLesson(catId, epId) {
        if (!this.ensureTeacherAccess()) return;
        const found = this.findEpisodeById(epId);
        if (!found) return;

        const confirmed = await this.showConfirmDialog(
            `ต้องการลบบทเรียน "${found.episode.epNumber}: ${found.episode.title}" ใช่หรือไม่?`,
            'ยืนยันการลบบทเรียน'
        );
        if (!confirmed) return;

        const categories = window.ELAW_DATA.categories || [];
        const cat = categories.find(c => c.id === catId);
        if (cat) {
            cat.episodes = (cat.episodes || []).filter(ep => ep.id !== epId);
        }

        await window.elawService.saveLessonsCatalog(
            categories,
            `ลบบทเรียน ${found.episode.epNumber}: ${found.episode.title}`
        );

        this.renderTeacherLessonsManager();
        this.showToast(`ลบบทเรียน "${found.episode.epNumber}" เรียบร้อยแล้ว`, 'info');
        await this.showAlertDialog(`ลบบทเรียน "${found.episode.epNumber}: ${found.episode.title}" เรียบร้อยแล้ว!`, 'info', 'ลบบทเรียนสำเร็จ');
    }

    async resetLessonsToDefault() {
        if (!this.ensureTeacherAccess()) return;
        const confirmed = await this.showConfirmDialog(
            'ต้องการคืนค่าบทเรียนทั้งหมดกลับเป็นบทเรียนเริ่มต้นของระบบ (6 บทเรียน) ใช่หรือไม่?',
            'ยืนยันการคืนค่าเริ่มต้น'
        );
        if (!confirmed) return;
        const defaults = JSON.parse(JSON.stringify(window.ELAW_DEFAULT_CATEGORIES || []));
        await window.elawService.saveLessonsCatalog(defaults, 'คืนค่าบทเรียนเริ่มต้นของระบบ');
        this.renderTeacherLessonsManager();
        this.showToast('คืนค่าบทเรียนเริ่มต้นเรียบร้อยแล้ว', 'success');
        await this.showAlertDialog('คืนค่าบทเรียนเริ่มต้นเรียบร้อยแล้ว!', 'success', 'คืนค่าสำเร็จ');
    }

    async openRubricGradingModal(groupId) {
        if (!this.ensureTeacherAccess()) return;
        const projects = await window.elawService.getAllPblProjects();
        const proj = projects.find(p => p.id === groupId);
        if (!proj) return;

        document.getElementById('rubric-modal-groupid').value = proj.id;
        document.getElementById('rubric-modal-groupname').textContent = `ประเมินกลุ่ม: ${proj.group_name}`;
        document.getElementById('rubric-modal-details').innerHTML = `
            <div class="small mb-1"><strong>ชื่อเรื่อง:</strong> ${this.escapeHtml(proj.step1_topic?.dramaTitle || '-')}</div>
            <div class="small mb-1"><strong>มาตราที่เกี่ยวข้อง:</strong> ${this.escapeHtml(proj.step1_topic?.legalSections || '-')}</div>
            <div class="small"><strong>สรุปข้อกฎหมาย:</strong> ${this.escapeHtml(proj.step4_conclusion?.legalFactCheck || '-')}</div>
        `;

        const criteriaContainer = document.getElementById('rubric-criteria-form-area');
        criteriaContainer.innerHTML = window.ELAW_DATA.rubricCriteria.map(c => {
            const currentVal = proj.rubric_score?.[c.id] || 4;
            return `
                <div class="mb-3 p-3 rounded bg-dark border border-secondary">
                    <label class="form-label fw-semibold text-danger">${c.dimension}</label>
                    <select class="form-select form-select-dark" id="grade_${c.id}">
                        ${[4, 3, 2, 1].map(score => `
                            <option value="${score}" ${Number(currentVal) === score ? 'selected' : ''}>
                                ${c.levels[score]}
                            </option>
                        `).join('')}
                    </select>
                </div>
            `;
        }).join('');

        document.getElementById('rubric-teacher-feedback').value = proj.teacher_feedback || '';
        new bootstrap.Modal(document.getElementById('rubricGradingModal')).show();
    }

    async saveRubricEvaluation(e) {
        e.preventDefault();
        if (!this.ensureTeacherAccess()) return;
        const groupId = document.getElementById('rubric-modal-groupid').value;
        const projects = await window.elawService.getAllPblProjects();
        const proj = projects.find(p => p.id === groupId);
        if (!proj) return;

        const rubricScore = {};
        let total = 0;
        window.ELAW_DATA.rubricCriteria.forEach(c => {
            const val = Number(document.getElementById(`grade_${c.id}`).value);
            rubricScore[c.id] = val;
            total += val;
        });

        proj.rubric_score = rubricScore;
        proj.total_rubric_score = total;
        proj.teacher_feedback = document.getElementById('rubric-teacher-feedback').value.trim();
        proj.status = 'graded';

        try {
            await window.elawService.savePblProject(proj);
            await window.elawService.logAction('grade_group', `ให้คะแนนกลุ่ม "${proj.group_name}" ได้ ${total}/20 คะแนน`);

            bootstrap.Modal.getInstance(document.getElementById('rubricGradingModal'))?.hide();
            await this.renderTeacherPortal();
            this.showToast(`บันทึกคะแนนกลุ่ม "${proj.group_name}" (${total}/20) ลง Supabase เรียบร้อยแล้ว`, 'success');
            await this.showAlertDialog(`บันทึกคะแนนกลุ่ม "${proj.group_name}" ได้ ${total} / 20 คะแนน เรียบร้อยแล้ว!`, 'success', 'บันทึกคะแนนสำเร็จ');
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'เกิดข้อผิดพลาด');
        }
    }

    filterTeacherScores(filterType = 'all') {
        this.teacherScoreFilter = filterType || 'all';
        this.renderTeacherScoresTable();
    }

    renderTeacherScoresTable() {
        const scoresTbody = document.getElementById('teacher-scores-tbody');
        if (!scoresTbody) return;

        const allScores = Array.isArray(this.teacherScoresCache) ? this.teacherScoresCache : [];
        const filtered = this.teacherScoreFilter === 'all'
            ? allScores
            : allScores.filter(s => s.exam_type === this.teacherScoreFilter);

        const emptyMsg = this.teacherScoreFilter === 'pretest'
            ? 'ยังไม่มีข้อมูลคะแนนแบบทดสอบก่อนเรียน'
            : this.teacherScoreFilter === 'posttest'
                ? 'ยังไม่มีข้อมูลคะแนนแบบทดสอบหลังเรียน'
                : 'ยังไม่มีข้อมูลคะแนนสอบในฐานข้อมูล Supabase';

        scoresTbody.innerHTML = filtered.length > 0 ? filtered.map(s => `
            <tr>
                <td>${this.escapeHtml(s.student_name || '-')}</td>
                <td class="small text-info">${this.escapeHtml(s.user_email)}</td>
                <td>
                    <span class="badge ${s.exam_type === 'pretest' ? 'bg-warning text-dark' : 'bg-success'}">
                        ${s.exam_type === 'pretest' ? 'ก่อนเรียน (Pretest)' : 'หลังเรียน (Posttest)'}
                    </span>
                </td>
                <td class="fw-bold">${s.score} / ${s.total_questions}</td>
                <td class="small text-secondary">${new Date(s.created_at).toLocaleString('th-TH')}</td>
            </tr>
        `).join('') : `<tr><td colspan="5" class="text-center text-secondary py-4">${emptyMsg}</td></tr>`;
    }

    escapeCsvCell(value) {
        let str = value === null || value === undefined ? '' : String(value);
        // ป้องกัน CSV / Excel Formula Injection (ยกเว้นตัวเลขและค่าผลต่างที่เป็นตัวเลขชัดเจน)
        const isPureNumber = /^[+-]?\d+(\.\d+)?$/.test(str.trim());
        if (!isPureNumber && /^[=+\-@\t\r]/.test(str)) {
            str = `'${str}`;
        }
        if (/[",\r\n]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
    }

    downloadCsvFile(filename, headers, rows) {
        const lines = [
            headers.map(h => this.escapeCsvCell(h)).join(','),
            ...rows.map(row => row.map(cell => this.escapeCsvCell(cell)).join(','))
        ];
        const csvContent = '\uFEFF' + lines.join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    async exportExamScoresCsv(filterType = 'all') {
        if (!this.ensureTeacherAccess()) return;
        const allScores = await window.elawService.getAllExamScores();
        const filtered = filterType === 'all'
            ? allScores
            : allScores.filter(s => s.exam_type === filterType);

        if (!filtered.length) {
            const label = filterType === 'pretest'
                ? 'แบบทดสอบก่อนเรียน'
                : filterType === 'posttest'
                    ? 'แบบทดสอบหลังเรียน'
                    : 'แบบทดสอบ';
            this.showToast(`ยังไม่มีข้อมูลคะแนน${label}สำหรับส่งออก`, 'warning');
            return;
        }

        const headers = [
            'ลำดับ',
            'ชื่อ - นามสกุล',
            'อีเมล Gmail',
            'ประเภทแบบทดสอบ',
            'คะแนนที่ได้',
            'คะแนนเต็ม',
            'ร้อยละ (%)',
            'เวลาที่ใช้ (วินาที)',
            'วัน-เวลาที่ส่ง'
        ];

        let scoreSum = 0;
        let totalSum = 0;
        const rows = filtered.map((s, idx) => {
            const score = Number(s.score) || 0;
            const total = Number(s.total_questions) || 20;
            const pct = total > 0 ? ((score / total) * 100).toFixed(2) : '0.00';
            scoreSum += score;
            totalSum += total;
            return [
                idx + 1,
                s.student_name || '-',
                s.user_email || '-',
                s.exam_type === 'pretest' ? 'ก่อนเรียน (Pre-test)' : 'หลังเรียน (Post-test)',
                score,
                total,
                pct,
                Number(s.duration_seconds) || 0,
                s.created_at ? new Date(s.created_at).toLocaleString('th-TH') : '-'
            ];
        });

        const avgScore = (scoreSum / filtered.length).toFixed(2);
        const avgPct = totalSum > 0 ? ((scoreSum / totalSum) * 100).toFixed(2) : '0.00';
        rows.push([]);
        rows.push(['สรุปภาพรวม', `จำนวนทั้งหมด ${filtered.length} รายการ`, '', '', avgScore, (totalSum / filtered.length).toFixed(2), avgPct, '', 'ค่าเฉลี่ยรวม']);

        const dateTag = new Date().toISOString().slice(0, 10);
        const prefix = filterType === 'pretest'
            ? 'ELaw_Pretest_Scores'
            : filterType === 'posttest'
                ? 'ELaw_Posttest_Scores'
                : 'ELaw_All_Exam_Scores';
        this.downloadCsvFile(`${prefix}_${dateTag}.csv`, headers, rows);

        const typeText = filterType === 'pretest' ? 'ก่อนเรียน' : filterType === 'posttest' ? 'หลังเรียน' : 'ทั้งหมด';
        window.elawService.logAction('export_exam_scores', `ส่งออกคะแนนแบบทดสอบ${typeText} (${filtered.length} รายการ)`).catch(() => { });
        this.showToast(`ส่งออกไฟล์คะแนน${typeText} (${filtered.length} รายการ) เรียบร้อยแล้ว`, 'success');
    }

    async exportExamScoresSummaryCsv() {
        if (!this.ensureTeacherAccess()) return;
        const allScores = await window.elawService.getAllExamScores();
        if (!allScores.length) {
            this.showToast('ยังไม่มีข้อมูลคะแนนแบบทดสอบสำหรับส่งออก', 'warning');
            return;
        }

        // เรียงจากล่าสุดไปเก่าสุด เพื่อให้แต่ละคนใช้คะแนนล่าสุดของก่อนเรียนและหลังเรียน
        const sorted = [...allScores].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        const byStudent = new Map();

        sorted.forEach(s => {
            const key = (s.user_email || '').trim().toLowerCase() || (s.student_name || 'unknown');
            if (!byStudent.has(key)) {
                byStudent.set(key, {
                    student_name: s.student_name || '-',
                    user_email: s.user_email || '-',
                    pretest: null,
                    posttest: null
                });
            }
            const entry = byStudent.get(key);
            if ((!entry.student_name || entry.student_name === '-') && s.student_name) {
                entry.student_name = s.student_name;
            }
            if (s.exam_type === 'pretest' && !entry.pretest) {
                entry.pretest = s;
            } else if (s.exam_type === 'posttest' && !entry.posttest) {
                entry.posttest = s;
            }
        });

        const students = Array.from(byStudent.values()).sort((a, b) =>
            (a.student_name || '').localeCompare(b.student_name || '', 'th')
        );

        const headers = [
            'ลำดับ',
            'ชื่อ - นามสกุล',
            'อีเมล Gmail',
            'คะแนนก่อนเรียน (Pre-test)',
            'คะแนนเต็มก่อนเรียน',
            'ร้อยละก่อนเรียน (%)',
            'วัน-เวลาที่ส่งก่อนเรียน',
            'คะแนนหลังเรียน (Post-test)',
            'คะแนนเต็มหลังเรียน',
            'ร้อยละหลังเรียน (%)',
            'วัน-เวลาที่ส่งหลังเรียน',
            'ผลต่างคะแนน (หลัง - ก่อน)',
            'พัฒนาการร้อยละ (%)'
        ];

        let preCount = 0;
        let preSum = 0;
        let postCount = 0;
        let postSum = 0;
        let diffCount = 0;
        let diffSum = 0;

        const rows = students.map((st, idx) => {
            const pre = st.pretest;
            const post = st.posttest;

            const preScore = pre ? Number(pre.score) : null;
            const preTotal = pre ? (Number(pre.total_questions) || 20) : null;
            const prePct = pre && preTotal > 0 ? ((preScore / preTotal) * 100) : null;

            const postScore = post ? Number(post.score) : null;
            const postTotal = post ? (Number(post.total_questions) || 20) : null;
            const postPct = post && postTotal > 0 ? ((postScore / postTotal) * 100) : null;

            if (preScore !== null) { preCount++; preSum += preScore; }
            if (postScore !== null) { postCount++; postSum += postScore; }

            let diffScoreStr = '-';
            let diffPctStr = '-';
            if (preScore !== null && postScore !== null) {
                const diff = postScore - preScore;
                diffCount++;
                diffSum += diff;
                diffScoreStr = diff > 0 ? `+${diff}` : String(diff);
                const diffPct = postPct - prePct;
                diffPctStr = diffPct > 0 ? `+${diffPct.toFixed(2)}` : diffPct.toFixed(2);
            }

            return [
                idx + 1,
                st.student_name,
                st.user_email,
                preScore !== null ? preScore : '-',
                preTotal !== null ? preTotal : '-',
                prePct !== null ? prePct.toFixed(2) : '-',
                pre?.created_at ? new Date(pre.created_at).toLocaleString('th-TH') : '-',
                postScore !== null ? postScore : '-',
                postTotal !== null ? postTotal : '-',
                postPct !== null ? postPct.toFixed(2) : '-',
                post?.created_at ? new Date(post.created_at).toLocaleString('th-TH') : '-',
                diffScoreStr,
                diffPctStr
            ];
        });

        const avgPre = preCount > 0 ? (preSum / preCount).toFixed(2) : '-';
        const avgPost = postCount > 0 ? (postSum / postCount).toFixed(2) : '-';
        const avgDiff = diffCount > 0 ? (diffSum / diffCount).toFixed(2) : '-';

        rows.push([]);
        rows.push([
            'สรุปจำนวนผู้เข้าสอบ (คน)',
            `${students.length} คน`,
            '',
            `ก่อนเรียน ${preCount} คน`,
            '',
            '',
            '',
            `หลังเรียน ${postCount} คน`,
            '',
            '',
            '',
            `ครบทั้ง 2 ครั้ง ${diffCount} คน`,
            ''
        ]);
        rows.push([
            'ค่าเฉลี่ย (Mean)',
            '',
            '',
            avgPre,
            '',
            '',
            '',
            avgPost,
            '',
            '',
            '',
            avgDiff,
            ''
        ]);

        const dateTag = new Date().toISOString().slice(0, 10);
        this.downloadCsvFile(`ELaw_PrePost_Summary_${dateTag}.csv`, headers, rows);

        window.elawService.logAction('export_exam_scores_summary', `ส่งออกสรุปคะแนนก่อนเรียน-หลังเรียน (${students.length} คน)`).catch(() => { });
        this.showToast(`ส่งออกไฟล์สรุปคะแนนก่อน-หลังเรียน (${students.length} คน) เรียบร้อยแล้ว`, 'success');
    }

    async exportLogsCsv() {
        if (!this.ensureTeacherAccess()) return;
        const logs = await window.elawService.getUserLogs();
        const header = ['Timestamp', 'Name', 'Email', 'Action', 'Detail'];
        const rows = logs.map(l => [
            l.created_at,
            l.user_name || '',
            l.user_email || '',
            l.action_type || '',
            l.action_detail || ''
        ]);
        this.downloadCsvFile(`ELaw_Logs_${new Date().toISOString().slice(0, 10)}.csv`, header, rows);
    }

    async openGeminiGemsDirect() {
        const drawer = document.getElementById('elaw-ai-drawer');
        if (drawer) {
            this.openAiCoachDrawer();
            return;
        }
        const url = this.sanitizeUrl(window.ELAW_CONFIG.GEMINI_GEMS_URL) || 'https://gemini.google.com/app';
        await window.elawService.logAction('open_gemini_gems', 'คลิกปุ่มเข้าใช้งาน Gemini Gems');
        window.open(url, '_blank', 'noopener,noreferrer');
    }

    openAiCoachDrawer() {
        const drawer = document.getElementById('elaw-ai-drawer');
        if (!drawer) return;
        drawer.classList.remove('d-none');

        if (this.aiCoachMessages.length === 0) {
            this.aiCoachMessages = [
                {
                    role: 'model',
                    text: 'สวัสดีครับ! ผมคือ **ELaw AI Coach** 🤖⚖️\nผู้ช่วยประจำรายวิชา พ.ร.บ.คอมพิวเตอร์ พร้อมช่วยกลุ่มของคุณ:\n• อธิบายมาตราและอัตราโทษให้เข้าใจง่าย\n• คิดพล็อตเรื่องและวางโครงบทละครสั้น PBL\n• ตรวจความถูกต้องข้อกฎหมายเทียบเกณฑ์ Rubric 20 คะแนน\n\nเลือกกดปุ่มคำถามด่วนด้านบน หรือพิมพ์คำถามได้เลยครับ!'
                }
            ];
            this.renderAiCoachMessages();
        }
        setTimeout(() => document.getElementById('elaw-ai-input')?.focus(), 80);
        window.elawService.logAction('open_gemini_gems', 'เปิดหน้าต่างแชท ELaw AI Coach ในระบบ').catch(() => { });
    }

    closeAiCoachDrawer() {
        document.getElementById('elaw-ai-drawer')?.classList.add('d-none');
    }

    resetAiCoachChat() {
        this.aiCoachMessages = [];
        this.openAiCoachDrawer();
    }

    askAiCoachPreset(promptText) {
        const input = document.getElementById('elaw-ai-input');
        if (input) input.value = promptText;
        this.sendAiCoachMessage(promptText);
    }

    handleAiCoachSubmit(e) {
        e.preventDefault();
        const input = document.getElementById('elaw-ai-input');
        if (!input) return;
        const text = input.value.trim();
        if (!text || this.aiCoachLoading) return;
        this.sendAiCoachMessage(text);
    }

    async sendAiCoachMessage(text) {
        const cleanText = (text || '').trim();
        if (!cleanText || this.aiCoachLoading) return;

        const input = document.getElementById('elaw-ai-input');
        const sendBtn = document.getElementById('elaw-ai-send-btn');
        if (input) input.value = '';

        this.aiCoachMessages.push({ role: 'user', text: cleanText });
        this.aiCoachLoading = true;
        if (sendBtn) sendBtn.disabled = true;
        this.renderAiCoachMessages();

        try {
            const res = await fetch('/api/ai-coach', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messages: this.aiCoachMessages.filter(m => m.role === 'user' || m.role === 'model').slice(-16)
                })
            });
            const data = await res.json().catch(() => ({}));
            const replyText = data?.reply || 'ขออภัยครับ ระบบไม่สามารถตอบกลับได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง';
            this.aiCoachMessages.push({ role: 'model', text: replyText });
        } catch (err) {
            this.aiCoachMessages.push({
                role: 'model',
                text: 'ไม่สามารถเชื่อมต่อผู้ช่วย AI ได้ในขณะนี้ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่อีกครั้งครับ'
            });
        } finally {
            this.aiCoachLoading = false;
            if (sendBtn) sendBtn.disabled = false;
            this.renderAiCoachMessages();
            setTimeout(() => document.getElementById('elaw-ai-input')?.focus(), 50);
        }
    }

    formatAiTextSafe(rawText) {
        const escaped = this.escapeHtml(rawText || '');
        return escaped
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.+?)\*/g, '<em>$1</em>')
            .replace(/\n/g, '<br>');
    }

    renderAiCoachMessages() {
        const container = document.getElementById('elaw-ai-messages');
        if (!container) return;

        let html = this.aiCoachMessages.map((msg, idx) => `
            <div class="elaw-ai-msg ${msg.role === 'user' ? 'user' : 'model'}">
                <div>${this.formatAiTextSafe(msg.text)}</div>
                ${msg.role === 'model' && idx > 0 ? `
                    <div class="text-end">
                        <button type="button" class="btn btn-outline-secondary text-light elaw-ai-copy-btn"
                            data-ai-idx="${idx}">
                            <i class="bi bi-clipboard me-1"></i>คัดลอก
                        </button>
                    </div>
                ` : ''}
            </div>
        `).join('');

        if (this.aiCoachLoading) {
            html += `
                <div class="elaw-ai-msg model text-secondary">
                    <span class="spinner-border spinner-border-sm me-2"></span>กำลังเรียบเรียงคำแนะนำ...
                </div>
            `;
        }

        container.innerHTML = html;
        container.querySelectorAll('.elaw-ai-copy-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const msg = this.aiCoachMessages[Number(btn.dataset.aiIdx)];
                if (msg && navigator.clipboard) {
                    await navigator.clipboard.writeText(msg.text);
                    this.showToast('คัดลอกข้อความเรียบร้อยแล้ว', 'success');
                }
            });
        });
        container.scrollTop = container.scrollHeight;
    }

    populateSettingsModal() {
        if (this.isTeacherPage && !window.elawService.isAuthorizedTeacher()) return;
        const urlInput = document.getElementById('config-supabase-url');
        const keyInput = document.getElementById('config-supabase-key');
        const gemsInput = document.getElementById('config-gemini-url');
        if (urlInput) urlInput.value = window.ELAW_CONFIG.SUPABASE_URL.includes('your-project-id') ? '' : window.ELAW_CONFIG.SUPABASE_URL;
        if (keyInput) keyInput.value = window.ELAW_CONFIG.SUPABASE_ANON_KEY.includes('your-supabase-anon-key') ? '' : window.ELAW_CONFIG.SUPABASE_ANON_KEY;
        if (gemsInput) gemsInput.value = window.ELAW_CONFIG.GEMINI_GEMS_URL;
    }

    async saveSettingsFromModal(e) {
        e.preventDefault();
        if (!this.ensureTeacherAccess()) return;
        const url = document.getElementById('config-supabase-url').value;
        const key = document.getElementById('config-supabase-key').value;
        const gems = document.getElementById('config-gemini-url').value;

        try {
            window.saveElawConfig(url, key, gems);
        } catch (err) {
            this.showToast(err.message, 'warning');
            await this.showAlertDialog(err.message, 'warning', 'ข้อมูลไม่ถูกต้อง');
            return;
        }
        window.elawService.initClient();

        const modalEl = document.getElementById('settingsModal');
        if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();

        if (!this.isTeacherPage) {
            await this.refreshStudentGroupAndPbl();
            await this.renderPblSharedBoard();
        } else {
            await this.renderTeacherPortal();
        }
        this.showToast('บันทึกการตั้งค่าและเชื่อมต่อฐานข้อมูล Supabase เรียบร้อยแล้ว', 'success');
        await this.showAlertDialog('บันทึกการตั้งค่าระบบเรียบร้อยแล้ว!', 'success', 'บันทึกการตั้งค่าสำเร็จ');
    }

    // ========================================================================
    // Custom Animated Dark-Cinema Dialogs (แทนที่ Browser alert / confirm)
    // ========================================================================
    showAlertDialog(message, type = 'success', title = 'แจ้งเตือนจากระบบ') {
        return new Promise(resolve => {
            const existing = document.getElementById('elaw-custom-dialog');
            if (existing) existing.remove();

            const iconClass = type === 'success'
                ? 'bi-check-circle-fill'
                : type === 'warning'
                    ? 'bi-exclamation-triangle-fill'
                    : 'bi-info-circle-fill';
            const iconTheme = type === 'success' ? 'success' : type === 'warning' ? 'warning' : 'info';

            const backdrop = document.createElement('div');
            backdrop.id = 'elaw-custom-dialog';
            backdrop.className = 'elaw-dialog-backdrop';
            backdrop.innerHTML = `
                <div class="elaw-dialog-box">
                    <div class="elaw-dialog-icon ${iconTheme}">
                        <i class="bi ${iconClass}"></i>
                    </div>
                    <h5 class="fw-bold text-white mb-2">${this.escapeHtml(title)}</h5>
                    <p class="text-secondary small mb-4 lh-base">${this.escapeHtml(message)}</p>
                    <div class="d-flex justify-content-center">
                        <button type="button" class="btn btn-netflix-red px-5 py-2" id="elaw-dialog-ok-btn">
                            <i class="bi bi-check2 me-1"></i> ตกลง
                        </button>
                    </div>
                </div>
            `;
            document.body.appendChild(backdrop);

            const closeDialog = () => {
                backdrop.remove();
                resolve(true);
            };
            backdrop.querySelector('#elaw-dialog-ok-btn')?.addEventListener('click', closeDialog);
            backdrop.addEventListener('click', e => {
                if (e.target === backdrop) closeDialog();
            });
            backdrop.querySelector('#elaw-dialog-ok-btn')?.focus();
        });
    }

    showConfirmDialog(message, title = 'ยืนยันการดำเนินการ') {
        return new Promise(resolve => {
            const existing = document.getElementById('elaw-custom-dialog');
            if (existing) existing.remove();

            const backdrop = document.createElement('div');
            backdrop.id = 'elaw-custom-dialog';
            backdrop.className = 'elaw-dialog-backdrop';
            backdrop.innerHTML = `
                <div class="elaw-dialog-box">
                    <div class="elaw-dialog-icon confirm">
                        <i class="bi bi-question-circle-fill"></i>
                    </div>
                    <h5 class="fw-bold text-white mb-2">${this.escapeHtml(title)}</h5>
                    <p class="text-secondary small mb-4 lh-base">${this.escapeHtml(message)}</p>
                    <div class="d-flex justify-content-center gap-2">
                        <button type="button" class="btn btn-netflix-secondary px-4 py-2" id="elaw-dialog-cancel-btn">
                            ยกเลิก
                        </button>
                        <button type="button" class="btn btn-netflix-red px-4 py-2" id="elaw-dialog-confirm-btn">
                            <i class="bi bi-check2-circle me-1"></i> ยืนยัน
                        </button>
                    </div>
                </div>
            `;
            document.body.appendChild(backdrop);

            const finish = (result) => {
                backdrop.remove();
                resolve(result);
            };
            backdrop.querySelector('#elaw-dialog-confirm-btn')?.addEventListener('click', () => finish(true));
            backdrop.querySelector('#elaw-dialog-cancel-btn')?.addEventListener('click', () => finish(false));
            backdrop.addEventListener('click', e => {
                if (e.target === backdrop) finish(false);
            });
            backdrop.querySelector('#elaw-dialog-confirm-btn')?.focus();
        });
    }

    showToast(message, type = 'info') {
        const container = document.getElementById('elaw-toast-container');
        if (!container) return;
        const bgClass = type === 'success' ? 'bg-success' : type === 'warning' ? 'bg-warning text-dark' : 'bg-danger';
        const toastEl = document.createElement('div');
        toastEl.className = `toast align-items-center text-white ${bgClass} border-0 show mb-2`;
        toastEl.innerHTML = `
            <div class="d-flex">
                <div class="toast-body fw-medium">${this.escapeHtml(message)}</div>
                <button type="button" class="btn-close btn-close-white me-2 m-auto" onclick="this.closest('.toast').remove()"></button>
            </div>
        `;
        container.appendChild(toastEl);
        setTimeout(() => toastEl.remove(), 4000);
    }

    sanitizeUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (!trimmed) return '';
        try {
            const parsed = new URL(trimmed, window.location.origin);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.href;
            }
        } catch (e) {
            return '';
        }
        return '';
    }

    sanitizeHtml(html) {
        if (!html || typeof html !== 'string') return '';
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const blockedTags = ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'button', 'style', 'link', 'meta', 'base', 'svg', 'math'];
        blockedTags.forEach(tag => {
            doc.querySelectorAll(tag).forEach(el => el.remove());
        });
        doc.body.querySelectorAll('*').forEach(el => {
            Array.from(el.attributes).forEach(attr => {
                const name = attr.name.toLowerCase();
                const val = attr.value.trim().toLowerCase();
                if (name.startsWith('on') || name === 'srcdoc') {
                    el.removeAttribute(attr.name);
                } else if ((name === 'href' || name === 'src' || name === 'action') && !val.startsWith('https://') && !val.startsWith('http://') && !val.startsWith('#')) {
                    el.removeAttribute(attr.name);
                }
            });
            if (el.tagName === 'A' && el.getAttribute('target') === '_blank') {
                el.setAttribute('rel', 'noopener noreferrer');
            }
        });
        return doc.body.innerHTML;
    }

    escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    escapeAttr(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }
}

window.elawApp = new ElawApp();
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.elawApp.init();
    });
} else {
    window.elawApp.init();
}
