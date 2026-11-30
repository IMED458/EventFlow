import { DatabaseSync } from 'node:sqlite';
import {
  ALL_PERMISSIONS,
  ROLE_DEFAULT_PERMISSIONS,
  RoleCode,
  normalizeSearchText,
} from '../lib/domain';
import { createQrCredentialPayload, generateId, hashPassword } from './crypto';
import { runInTransaction } from './db';
import { insertPresetTemplatesForEvent } from './services/eventBootstrapService';

const ROLE_META: Record<RoleCode, { ka: string; en: string; descKa: string }> = {
  super_admin: {
    ka: 'სუპერ ადმინი',
    en: 'Super Admin',
    descKa: 'პლატფორმის სრული ადმინისტრირება',
  },
  org_admin: {
    ka: 'ორგანიზაციის ადმინი',
    en: 'Organization Admin',
    descKa: 'ორგანიზაციის, ღონისძიებებისა და გუნდის სრული მართვა',
  },
  event_manager: {
    ka: 'ღონისძიების მენეჯერი',
    en: 'Event Manager',
    descKa: 'მინიჭებული ღონისძიებების, ბილეთების და სტუმრების მართვა',
  },
  ticket_manager: {
    ka: 'ბილეთების / მოსაწვევების მენეჯერი',
    en: 'Ticket / Invitation Manager',
    descKa: 'სტუმრების დამატება, მოსაწვევების გაცემა და QR გენერაცია',
  },
  door_supervisor: {
    ka: 'კარის სუპერვაიზერი',
    en: 'Door Supervisor',
    descKa: 'შესასვლელების კონტროლი, სკანირება და შეცდომების კორექტირება',
  },
  door_staff: {
    ka: 'სკანერის ოპერატორი',
    en: 'Door Staff / Scanner Operator',
    descKa: 'QR სკანირება და სტუმრების სიით შეშვება',
  },
  vip_staff: {
    ka: 'VIP / ბექსთეიჯ პერსონალი',
    en: 'VIP / Backstage Access Staff',
    descKa: 'დახურულ ზონებში წვდომის შემოწმება',
  },
  analyst: {
    ka: 'ანალიტიკოსი / დამკვირვებელი',
    en: 'Analyst / Viewer',
    descKa: 'სტატისტიკისა და ანგარიშების წაკითხვის უფლება',
  },
};

export function ensureRolesAndPermissions(db: DatabaseSync) {
  runInTransaction(db, () => {
    const upsertPerm = db.prepare(`
      INSERT INTO permissions (id, code, category, description_ka, description_en)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO NOTHING
    `);
    for (const perm of ALL_PERMISSIONS) {
      const cat = perm.split(':')[0];
      upsertPerm.run(`perm_${perm}`, perm, cat, perm, perm);
    }

    const upsertRole = db.prepare(`
      INSERT INTO roles (id, code, name_ka, name_en, description_ka, description_en, is_system)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(code) DO UPDATE SET
        name_ka = excluded.name_ka,
        name_en = excluded.name_en,
        description_ka = excluded.description_ka
    `);

    const insertRolePerm = db.prepare(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      VALUES (?, ?)
    `);

    for (const roleCode of Object.keys(ROLE_DEFAULT_PERMISSIONS) as RoleCode[]) {
      const meta = ROLE_META[roleCode];
      const roleId = `role_${roleCode}`;
      upsertRole.run(roleId, roleCode, meta.ka, meta.en, meta.descKa, meta.en);
      for (const perm of ROLE_DEFAULT_PERMISSIONS[roleCode]) {
        insertRolePerm.run(roleId, `perm_${perm}`);
      }
    }
  });
}

export async function seedDatabaseIfEmpty(db: DatabaseSync) {
  ensureRolesAndPermissions(db);

  if (process.env.ENABLE_DEMO_SEED === 'false') {
    return;
  }

  const existingOrg = db.prepare('SELECT id FROM organizations LIMIT 1').get();
  if (existingOrg) {
    // Ensure seeded demo events receive the new refined design presets if not already present
    const appliedDesigns = db
      .prepare('SELECT id FROM schema_migrations WHERE id = ?')
      .get('003_refined_designs') as { id: string } | undefined;
    if (!appliedDesigns) {
      const evs = db
        .prepare('SELECT id, organization_id, name, venue_name, start_at, has_vip FROM events')
        .all() as Array<{
        id: string;
        organization_id: string;
        name: string;
        venue_name: string;
        start_at: string;
        has_vip: number;
      }>;
      runInTransaction(db, () => {
        for (const ev of evs) {
          insertPresetTemplatesForEvent(db, {
            organizationId: ev.organization_id,
            eventId: ev.id,
            eventName: ev.name,
            venueName: ev.venue_name,
            startAt: ev.start_at,
            hasVip: ev.has_vip !== 0,
            createdBy: 'usr_admin',
          });
        }
        db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('003_refined_designs');
      });
    }
    return;
  }

  const defaultPass = process.env.SEED_ADMIN_PASSWORD || 'EventFlow2027!';
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@eventflow.ge';
  const passwordHash = await hashPassword(defaultPass);

  runInTransaction(db, () => {
    const orgId = 'org_tbilisi_live';
    db.prepare(`
      INSERT INTO organizations (id, name, slug, default_language, timezone, settings_json)
      VALUES (?, ?, ?, 'ka', 'Asia/Tbilisi', ?)
    `).run(
      orgId,
      'Tbilisi Live Productions',
      'tbilisi-live',
      JSON.stringify({ allowDuplicateNameWarning: true, requireConfirmBeforeAdmit: true })
    );

    const demoUsers: Array<{ id: string; email: string; name: string; role: RoleCode; phone: string }> = [
      { id: 'usr_admin', email: adminEmail, name: 'გიორგი ადმინაშვილი', role: 'org_admin', phone: '+995 599 10 20 30' },
      { id: 'usr_manager', email: 'manager@eventflow.ge', name: 'მარიამ კვარაცხელია', role: 'event_manager', phone: '+995 599 22 33 44' },
      { id: 'usr_tickets', email: 'tickets@eventflow.ge', name: 'სალომე ბერიძე', role: 'ticket_manager', phone: '+995 577 44 55 66' },
      { id: 'usr_supervisor', email: 'supervisor@eventflow.ge', name: 'ლაშა ჯავახიშვილი', role: 'door_supervisor', phone: '+995 595 77 88 99' },
      { id: 'usr_scanner', email: 'scanner@eventflow.ge', name: 'თორნიკე მელაძე', role: 'door_staff', phone: '+995 555 11 22 33' },
      { id: 'usr_vipstaff', email: 'vipstaff@eventflow.ge', name: 'ანა ლომიძე', role: 'vip_staff', phone: '+995 591 66 77 88' },
      { id: 'usr_analyst', email: 'analyst@eventflow.ge', name: 'ნიკა შენგელია', role: 'analyst', phone: '+995 593 99 00 11' },
    ];

    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, phone, is_active)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    const insertMember = db.prepare(`
      INSERT INTO organization_memberships (id, organization_id, user_id, role_id, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);

    for (const u of demoUsers) {
      insertUser.run(u.id, u.email, passwordHash, u.name, u.phone);
      insertMember.run(generateId('mem'), orgId, u.id, `role_${u.role}`);
    }

    // Venues
    const venueMainId = 'ven_main_arena';
    const venueHallId = 'ven_philharmonia';
    db.prepare(`INSERT INTO venues (id, organization_id, name, address, city, capacity) VALUES (?, ?, ?, ?, ?, ?)`).run(
      venueMainId,
      orgId,
      'Main Arena Tbilisi',
      '14 Marshall Gelovani Ave',
      'Tbilisi',
      5000
    );
    db.prepare(`INSERT INTO venues (id, organization_id, name, address, city, capacity) VALUES (?, ?, ?, ?, ?, ?)`).run(
      venueHallId,
      orgId,
      'Tbilisi Concert Hall',
      '1 Melikishvili Ave',
      'Tbilisi',
      1200
    );

    // Events
    const ev1Id = 'ev_summer_2027';
    const ev2Id = 'ev_tech_2027';
    db.prepare(`
      INSERT INTO events (
        id, organization_id, venue_id, manager_user_id, name, description,
        cover_image_url, venue_name, location, start_at, end_at, timezone,
        status, total_capacity, estimated_attendees, auto_admit_on_scan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ev1Id,
      orgId,
      venueMainId,
      'usr_manager',
      'SUMMER FESTIVAL 2027',
      'ზაფხულის მთავარი მუსიკალური ფესტივალი თბილისში — ელექტრონული და ცოცხალი მუსიკის სცენები.',
      '/src/assets/images/event_summer_festival_1794512419707.jpg',
      'Main Arena',
      'Tbilisi, Georgia',
      '2027-08-15T18:00:00+04:00',
      '2027-08-16T05:00:00+04:00',
      'Asia/Tbilisi',
      'active',
      5000,
      2800,
      0
    );

    db.prepare(`
      INSERT INTO events (
        id, organization_id, venue_id, manager_user_id, name, description,
        cover_image_url, venue_name, location, start_at, end_at, timezone,
        status, total_capacity, estimated_attendees, auto_admit_on_scan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ev2Id,
      orgId,
      venueHallId,
      'usr_manager',
      'TBILISI TECH SUMMIT 2027',
      'საერთაშორისო ტექნოლოგიური კონფერენცია და ინვესტორთა ფორუმი.',
      '/src/assets/images/event_summer_festival_1794512419707.jpg',
      'Tbilisi Concert Hall',
      'Tbilisi, Georgia',
      '2027-09-22T09:30:00+04:00',
      '2027-09-22T20:00:00+04:00',
      'Asia/Tbilisi',
      'published',
      1200,
      950,
      0
    );

    // Access zones for Summer Festival
    const zGeneral = 'zone_sf_general';
    const zVip = 'zone_sf_vip';
    const zBackstage = 'zone_sf_backstage';
    const zStaff = 'zone_sf_staff';

    const insertZone = db.prepare(`
      INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertZone.run(zGeneral, ev1Id, 'Main Arena (General)', 'GENERAL', 'მთავარი სცენა და ზოგადი სივრცე', 4200, 0);
    insertZone.run(zVip, ev1Id, 'VIP Lounge', 'VIP', 'VIP ტერასა და ლაუნჯი', 500, 1);
    insertZone.run(zBackstage, ev1Id, 'Backstage & Artist Area', 'BACKSTAGE', 'სცენისუკანა და არტისტების ზონა', 150, 1);
    insertZone.run(zStaff, ev1Id, 'Staff & Production', 'STAFF', 'ორგანიზატორების და ტექნიკური ჯგუფის სივრცე', 150, 1);

    // Zone for Event 2
    const zEv2Main = 'zone_tech_main';
    insertZone.run(zEv2Main, ev2Id, 'Main Auditorium', 'MAIN', 'მთავარი დარბაზი', 1200, 0);

    // Entry gates for Summer Festival
    const gateA = 'gate_sf_a';
    const gateB = 'gate_sf_b';
    const gateVip = 'gate_sf_vip';
    const gateBackstage = 'gate_sf_backstage';

    const insertGate = db.prepare(`
      INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    insertGate.run(gateA, ev1Id, 'Gate A — მთავარი შესასვლელი', 'GATE-A', 'main', zGeneral);
    insertGate.run(gateB, ev1Id, 'Gate B — ჩრდილოეთი შესასვლელი', 'GATE-B', 'main', zGeneral);
    insertGate.run(gateVip, ev1Id, 'VIP Entrance', 'GATE-VIP', 'vip', zVip);
    insertGate.run(gateBackstage, ev1Id, 'Backstage Checkpoint', 'GATE-BS', 'backstage', zBackstage);

    const gateEv2 = 'gate_tech_main';
    insertGate.run(gateEv2, ev2Id, 'Main Lobby Gate', 'TECH-A', 'main', zEv2Main);

    // Assign staff to Summer Festival
    const insertStaff = db.prepare(`
      INSERT INTO event_staff (id, event_id, user_id, role_id, assigned_gate_id, allowed_zone_ids_json, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    insertStaff.run(generateId('stf'), ev1Id, 'usr_manager', 'role_event_manager', null, JSON.stringify([zGeneral, zVip, zBackstage, zStaff]));
    insertStaff.run(generateId('stf'), ev1Id, 'usr_tickets', 'role_ticket_manager', null, JSON.stringify([zGeneral, zVip]));
    insertStaff.run(generateId('stf'), ev1Id, 'usr_supervisor', 'role_door_supervisor', gateA, JSON.stringify([zGeneral, zVip, zBackstage]));
    insertStaff.run(generateId('stf'), ev1Id, 'usr_scanner', 'role_door_staff', gateA, JSON.stringify([zGeneral]));
    insertStaff.run(generateId('stf'), ev1Id, 'usr_vipstaff', 'role_vip_staff', gateVip, JSON.stringify([zVip, zBackstage]));
    insertStaff.run(generateId('stf'), ev1Id, 'usr_analyst', 'role_analyst', null, JSON.stringify([]));

    // Invitation templates
    const tplVip = 'tpl_vip_gold';
    const tplModern = 'tpl_modern_ivory';
    db.prepare(`
      INSERT INTO invitation_templates (
        id, organization_id, event_id, name, orientation, width, height,
        background_url, background_color, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tplVip, orgId, ev1Id, 'VIP Gold Edition', 'portrait', 900, 1200, '', '#111827', 'usr_admin');

    db.prepare(`
      INSERT INTO invitation_templates (
        id, organization_id, event_id, name, orientation, width, height,
        background_url, background_color, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tplModern, orgId, ev1Id, 'Modern Minimal Ivory', 'portrait', 900, 1200, '', '#F8FAFC', 'usr_admin');

    const insertEl = db.prepare(`
      INSERT INTO template_elements (
        id, template_id, element_type, placeholder_key, text_content,
        x, y, width, height, font_family, font_size, font_weight, color, align, z_index
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // VIP Gold elements
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{event_name}}', 'SUMMER FESTIVAL 2027', 75, 110, 750, 70, 'Plus Jakarta Sans', 40, '700', '#F59E0B', 'center', 1);
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{ticket_type}}', 'VIP Invitation', 150, 210, 600, 46, 'Plus Jakarta Sans', 24, '600', '#E2E8F0', 'center', 2);
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{guest_name}}', 'გიორგი ბერიძე', 75, 360, 750, 70, 'Noto Sans Georgian', 42, '700', '#FFFFFF', 'center', 3);
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{event_date}}', '15 Aug 2027 · 18:00 · Main Arena', 100, 450, 700, 40, 'Plus Jakarta Sans', 22, '500', '#94A3B8', 'center', 4);
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{admission_count}}', 'დაშვება: 2 პერსონა', 200, 520, 500, 36, 'Noto Sans Georgian', 20, '500', '#FCD34D', 'center', 5);
    insertEl.run(generateId('el'), tplVip, 'qr', '{{qr_code}}', '', 300, 650, 300, 300, 'Plus Jakarta Sans', 16, '400', '#000000', 'center', 6);
    insertEl.run(generateId('el'), tplVip, 'placeholder', '{{ticket_number}}', 'EF-SF-0001', 250, 990, 400, 36, 'JetBrains Mono', 20, '500', '#94A3B8', 'center', 7);

    // Modern Ivory elements
    insertEl.run(generateId('el'), tplModern, 'placeholder', '{{event_name}}', 'SUMMER FESTIVAL 2027', 75, 120, 750, 70, 'Plus Jakarta Sans', 38, '700', '#0F172A', 'center', 1);
    insertEl.run(generateId('el'), tplModern, 'placeholder', '{{ticket_type}}', 'General Admission', 150, 210, 600, 44, 'Plus Jakarta Sans', 22, '600', '#4F46E5', 'center', 2);
    insertEl.run(generateId('el'), tplModern, 'placeholder', '{{guest_name}}', 'სტუმარი', 75, 340, 750, 70, 'Noto Sans Georgian', 40, '700', '#0F172A', 'center', 3);
    insertEl.run(generateId('el'), tplModern, 'placeholder', '{{event_date}}', '15 Aug 2027 · Main Arena', 100, 420, 700, 40, 'Plus Jakarta Sans', 20, '500', '#475569', 'center', 4);
    insertEl.run(generateId('el'), tplModern, 'qr', '{{qr_code}}', '', 300, 610, 300, 300, 'Plus Jakarta Sans', 16, '400', '#000000', 'center', 5);
    insertEl.run(generateId('el'), tplModern, 'placeholder', '{{ticket_number}}', 'EF-SF-0002', 250, 960, 400, 36, 'JetBrains Mono', 18, '500', '#64748B', 'center', 6);

    // Ticket Categories for Summer Festival
    const catGeneral = 'cat_sf_general';
    const catRegular = 'cat_sf_regular';
    const catVip = 'cat_sf_vip';
    const catBackstage = 'cat_sf_backstage';
    const catStaff = 'cat_sf_staff';

    const insertCat = db.prepare(`
      INSERT INTO ticket_categories (
        id, event_id, name, color, description, total_quantity, issued_quantity,
        price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
        allowed_zone_ids_json, template_id, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertCat.run(catGeneral, ev1Id, 'General Admission', '#2563EB', 'ძირითადი სტანდარტული ბილეთი', 2000, 0, 85, 1, 0, JSON.stringify([gateA, gateB]), JSON.stringify([zGeneral]), tplModern);
    insertCat.run(catRegular, ev1Id, 'Regular Invitation', '#0D9488', 'სტანდარტული მოსაწვევი სტუმრებისთვის', 500, 0, 0, 1, 0, JSON.stringify([gateA, gateB]), JSON.stringify([zGeneral]), tplModern);
    insertCat.run(catVip, ev1Id, 'VIP Invitation', '#D97706', 'VIP ლაუნჯის და პრიორიტეტული შესვლის მოსაწვევი', 200, 0, 220, 2, 1, JSON.stringify([gateA, gateB, gateVip]), JSON.stringify([zGeneral, zVip]), tplVip);
    insertCat.run(catBackstage, ev1Id, 'Backstage Pass', '#7C3AED', 'ბექსთეიჯი და არტისტების ზონა', 50, 0, 0, 1, 1, JSON.stringify([gateA, gateVip, gateBackstage]), JSON.stringify([zGeneral, zVip, zBackstage]), tplVip);
    insertCat.run(catStaff, ev1Id, 'Staff Pass', '#475569', 'ორგანიზაციული და ტექნიკური პერსონალის საშვი', 50, 0, 0, 1, 1, JSON.stringify([gateA, gateB, gateVip, gateBackstage]), JSON.stringify([zGeneral, zVip, zBackstage, zStaff]), tplModern);

    const catTechVip = 'cat_tech_vip';
    insertCat.run(catTechVip, ev2Id, 'Tech Summit VIP', '#4F46E5', 'კონფერენციის VIP საშვი', 300, 0, 350, 1, 1, JSON.stringify([gateEv2]), JSON.stringify([zEv2Main]), null);

    // Guest Lists
    const glMain = 'gl_sf_main';
    const glVip = 'gl_sf_vip';
    const glSponsor = 'gl_sf_sponsor';
    const glArtist = 'gl_sf_artist';
    const glMedia = 'gl_sf_media';

    const insertList = db.prepare(`
      INSERT INTO guest_lists (id, event_id, name, description, default_category_id)
      VALUES (?, ?, ?, ?, ?)
    `);
    insertList.run(glMain, ev1Id, 'Main Guest List', 'ძირითადი სტუმრების სია', catRegular);
    insertList.run(glVip, ev1Id, 'VIP Guest List', 'VIP სტუმრები და პარტნიორები', catVip);
    insertList.run(glSponsor, ev1Id, 'Sponsor List', 'სპონსორებისა და პარტნიორი კომპანიების სია', catVip);
    insertList.run(glArtist, ev1Id, 'Artist & Crew List', 'არტისტები და ტექნიკური გუნდი', catBackstage);
    insertList.run(glMedia, ev1Id, 'Media & Press List', 'მედია და პრესის აკრედიტაცია', catRegular);

    // Helper to create guest + optional pass/QR
    const insertGuest = db.prepare(`
      INSERT INTO guests (
        id, organization_id, event_id, first_name, last_name, full_name,
        normalized_search, phone, email, company, notes, is_vip
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMembership = db.prepare(`
      INSERT INTO guest_list_memberships (
        id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'usr_admin')
    `);
    const insertPass = db.prepare(`
      INSERT INTO passes (
        id, event_id, category_id, guest_id, guest_list_id, ticket_number,
        pass_type, status, allowed_admissions, used_admissions, allow_reentry,
        template_id, issued_by, revoked_at, revoked_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'usr_admin', ?, ?)
    `);
    const insertQr = db.prepare(`
      INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    const incIssued = db.prepare(`
      UPDATE ticket_categories SET issued_quantity = issued_quantity + 1 WHERE id = ?
    `);

    const seedGuests = [
      {
        id: 'gst_giorgi',
        first: 'გიორგი',
        last: 'ბერიძე',
        phone: '+995 599 41 12 01',
        email: 'giorgi.beridze@example.ge',
        company: 'Bank of Georgia',
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 4,
        used: 2,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1001',
        notes: 'ჯგუფური VIP მოსაწვევი (4 პერსონა, 2 უკვე შემოვიდა)',
      },
      {
        id: 'gst_nino',
        first: 'ნინო',
        last: 'კაპანაძე',
        phone: '+995 577 88 21 09',
        email: 'nino.kapanadze@example.ge',
        company: 'Tbilisi Design Lab',
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1002',
        notes: 'ვალიდური VIP QR მოსაწვევი',
      },
      {
        id: 'gst_davit',
        first: 'დავით',
        last: 'მაისურაძე',
        phone: '+995 595 33 44 55',
        email: '',
        company: 'Adjara Group',
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: 'active' as const,
        withQr: false,
        ticketNo: '',
        notes: 'სტუმრების სიაშია QR-ის გარეშე (სახელით შეშვებისთვის)',
      },
      {
        id: 'gst_tamar',
        first: 'თამარ',
        last: 'ჩხეიძე',
        phone: '+995 591 20 30 40',
        email: 'tamar.ch@example.ge',
        company: '',
        vip: 0,
        listId: glMain,
        catId: catGeneral,
        allowed: 1,
        used: 1,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1003',
        notes: 'უკვე გამოყენებული General ბილეთი',
      },
      {
        id: 'gst_levan',
        first: 'ლევან',
        last: 'გელაშვილი',
        phone: '+995 555 90 80 70',
        email: 'levan.g@example.ge',
        company: 'Media House',
        vip: 0,
        listId: glMedia,
        catId: catRegular,
        allowed: 1,
        used: 0,
        status: 'revoked' as const,
        withQr: true,
        ticketNo: 'EF-SF-1004',
        notes: 'გაუქმებული მოსაწვევი',
      },
      {
        id: 'gst_nika',
        first: 'Nika',
        last: 'Lomidze',
        phone: '+995 599 77 11 22',
        email: 'nika.lomidze@studio.ge',
        company: 'Soundwave Crew',
        vip: 1,
        listId: glArtist,
        catId: catBackstage,
        allowed: 1,
        used: 1,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1005',
        notes: 'Backstage აკრედიტაცია',
      },
      {
        id: 'gst_elene',
        first: 'ელენე',
        last: 'აბაშიძე',
        phone: '+995 598 14 25 36',
        email: 'elene.abashidze@example.ge',
        company: 'TBC Concept',
        vip: 1,
        listId: glSponsor,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1006',
        notes: 'სპონსორის VIP მოსაწვევი',
      },
      {
        id: 'gst_saba',
        first: 'საბა',
        last: 'წერეთელი',
        phone: '',
        email: '',
        company: '',
        vip: 0,
        listId: glMain,
        catId: catGeneral,
        allowed: 1,
        used: 0,
        status: 'active' as const,
        withQr: true,
        ticketNo: 'EF-SF-1007',
        notes: 'აქტიური General ბილეთი VIP ზონის ტესტისთვის',
      },
    ];

    const insertAdm = db.prepare(`
      INSERT INTO admission_transactions (
        id, event_id, pass_id, guest_id, operator_user_id, gate_id, zone_id,
        method, action_type, people_count, idempotency_key, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'admit', ?, ?, 'committed', ?, ?)
    `);

    for (const g of seedGuests) {
      const fullName = `${g.first} ${g.last}`.trim();
      insertGuest.run(
        g.id,
        orgId,
        ev1Id,
        g.first,
        g.last,
        fullName,
        normalizeSearchText(`${fullName} ${g.phone} ${g.email} ${g.company}`),
        g.phone,
        g.email,
        g.company,
        g.notes,
        g.vip
      );
      insertMembership.run(generateId('glm'), g.listId, g.id, g.catId, g.allowed, g.notes);

      if (g.withQr) {
        const passId = `pass_${g.id}`;
        const tplId = g.catId === catVip || g.catId === catBackstage ? tplVip : tplModern;
        insertPass.run(
          passId,
          ev1Id,
          g.catId,
          g.id,
          g.listId,
          g.ticketNo,
          g.allowed > 1 ? 'group_invitation' : 'named_invitation',
          g.status,
          g.allowed,
          g.used,
          g.catId === catVip || g.catId === catBackstage ? 1 : 0,
          tplId,
          g.status === 'revoked' ? new Date().toISOString() : null,
          g.status === 'revoked' ? 'დაბრუნებული / გაუქმებული ტესტ მოსაწვევი' : null
        );
        const qr = createQrCredentialPayload(ev1Id, passId);
        insertQr.run(generateId('qr'), passId, ev1Id, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
        incIssued.run(g.catId);

        if (g.used > 0) {
          insertAdm.run(
            generateId('adm'),
            ev1Id,
            passId,
            g.id,
            'usr_scanner',
            g.catId === catVip ? gateVip : gateA,
            g.catId === catVip ? zVip : zGeneral,
            'qr',
            g.used,
            `seed_adm_${passId}`,
            'საწყისი დემო დაშვება',
            new Date(Date.now() - 3600_000).toISOString()
          );
        }
      }
    }

    // Also add 1 guest on Tech Summit 2027 with a QR so WRONG_EVENT can be tested easily
    const techGuestId = 'gst_tech_demo';
    insertGuest.run(
      techGuestId,
      orgId,
      ev2Id,
      'ალექსანდრე',
      'რუხაძე',
      'ალექსანდრე რუხაძე',
      normalizeSearchText('ალექსანდრე რუხაძე'),
      '+995 599 12 12 12',
      'alex@tech.ge',
      'GeoTech',
      'Tech Summit VIP',
      1
    );
    const techPassId = 'pass_tech_demo';
    insertPass.run(techPassId, ev2Id, catTechVip, techGuestId, null, 'EF-TECH-2001', 'named_invitation', 'active', 1, 0, 1, null, null, null);
    const techQr = createQrCredentialPayload(ev2Id, techPassId);
    insertQr.run(generateId('qr'), techPassId, ev2Id, techQr.tokenHash, techQr.tokenCiphertext, techQr.tokenPrefix);
    incIssued.run(catTechVip);

    // Seed a zone log and a denied scan attempt for realism
    db.prepare(`
      INSERT INTO access_zone_logs (id, event_id, pass_id, guest_id, zone_id, gate_id, operator_user_id, direction, result, reason)
      VALUES (?, ?, 'pass_gst_nika', 'gst_nika', ?, ?, 'usr_vipstaff', 'entry', 'granted', 'Backstage check-in')
    `).run(generateId('zlog'), ev1Id, zBackstage, gateBackstage);

    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, pass_id, result_code, message)
      VALUES (?, ?, ?, ?, 'usr_scanner', 'EF1.revoked', 'pass_gst_levan', 'REVOKED', 'გაუქმებული ბილეთის მცდელობა')
    `).run(generateId('scn'), ev1Id, gateA, zGeneral);

    db.prepare(`
      INSERT INTO audit_logs (id, organization_id, event_id, actor_user_id, action, target_type, target_id, after_json)
      VALUES (?, ?, ?, 'usr_admin', 'SYSTEM_SEED', 'event', ?, ?)
    `).run(generateId('aud'), orgId, ev1Id, ev1Id, JSON.stringify({ eventName: 'SUMMER FESTIVAL 2027' }));

    insertPresetTemplatesForEvent(db, {
      organizationId: orgId,
      eventId: ev1Id,
      eventName: 'SUMMER FESTIVAL 2027',
      venueName: 'Main Arena',
      startAt: '2027-08-15T18:00:00+04:00',
      hasVip: true,
      createdBy: 'usr_admin',
    });
    insertPresetTemplatesForEvent(db, {
      organizationId: orgId,
      eventId: ev2Id,
      eventName: 'TBILISI TECH SUMMIT 2027',
      venueName: 'Tbilisi Concert Hall',
      startAt: '2027-09-22T09:30:00+04:00',
      hasVip: true,
      createdBy: 'usr_admin',
    });
    db.prepare('INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)').run('003_refined_designs');
  });
}
