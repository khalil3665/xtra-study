#!/usr/bin/env node
/* يبني ملف بيانات المناهج اللي التطبيق بيقرأه من هيكل الوزارة (JSON).
 *
 *   node tools/curriculum-build.js out.js wave1.json wave2.json ...
 *
 * كل ملف بنفس الشكل: {stage, term, year, books:[{grade,subject,term,year,units:[{number,title,lessons:[{order,title,printed_page}]}]}]}
 * المخرج: window.XS_BOOKS (كتاب لكل صف+مادة) و window.XS_SUBJECTS (مواد كل صف،
 * الأساسي الأول وبعده كتب اللغات). مفيش أي نص من الكتاب — هيكل بس.
 *
 * مفيش أي تعديل يدوي على الملف الناتج: أعد تشغيل السكربت لو البيانات اتصلحت.
 */
const fs = require('fs');

const GRADE_ID = { 'الصف الأول الإعدادي': 'e1', 'الصف الثاني الإعدادي': 'e2', 'الصف الثالث الإعدادي': 'e3',
  'الصف الأول الابتدائي': 'p1', 'الصف الثاني الابتدائي': 'p2', 'الصف الثالث الابتدائي': 'p3',
  'الصف الرابع الابتدائي': 'p4', 'الصف الخامس الابتدائي': 'p5', 'الصف السادس الابتدائي': 'p6',
  'الصف الأول الثانوي': 's1', 'الصف الثاني الثانوي': 's2', 'الصف الثالث الثانوي': 's3' };
const GRADE_EN = { 'الصف الأول الإعدادي': 'Grade 7', 'الصف الثاني الإعدادي': 'Grade 8', 'الصف الثالث الإعدادي': 'Grade 9',
  'الصف الأول الابتدائي': 'Grade 1', 'الصف الثاني الابتدائي': 'Grade 2', 'الصف الثالث الابتدائي': 'Grade 3',
  'الصف الرابع الابتدائي': 'Grade 4', 'الصف الخامس الابتدائي': 'Grade 5', 'الصف السادس الابتدائي': 'Grade 6',
  'الصف الأول الثانوي': 'Grade 10', 'الصف الثاني الثانوي': 'Grade 11', 'الصف الثالث الثانوي': 'Grade 12' };
const SUBJ_EN = {
  'اللغة العربية': 'Arabic', 'الرياضيات': 'Mathematics', 'العلوم': 'Science', 'اللغة الإنجليزية': 'English',
  'الدراسات الاجتماعية': 'Social Studies', 'الكمبيوتر وتكنولوجيا المعلومات والاتصالات': 'Computer & ICT',
  'التربية الدينية الإسلامية': 'Islamic Religious Education', 'التربية الدينية المسيحية': 'Christian Religious Education',
  'الرياضيات (بالإنجليزية)': 'Mathematics (English)', 'الرياضيات (بالفرنسية)': 'Mathematics (French)',
  'العلوم (بالإنجليزية)': 'Science (English)', 'العلوم (بالفرنسية)': 'Science (French)',
  'الكمبيوتر وتكنولوجيا المعلومات والاتصالات (بالإنجليزية)': 'Computer & ICT (English)',
  'اللغة الإنجليزية (لغة أجنبية أولى)': 'English (first foreign language)',
  'اللغة الإنجليزية (لغة أجنبية ثانية)': 'English (second foreign language)',
  'اللغة الفرنسية (لغة أجنبية أولى)': 'French (first foreign language)',
  'اللغة الفرنسية (لغة أجنبية ثانية)': 'French (second foreign language)',
  'اكتشف': 'Discover', 'متعدد التخصصات': 'Multidisciplinary', 'المهارات المهنية': 'Vocational Skills',
  'تكنولوجيا المعلومات': 'Information Technology', 'اللغة الأجنبية الأولى': 'First foreign language',
  'اللغة الأجنبية الثانية': 'Second foreign language',
};
/* اسم بيتعرض أقصر من الاسم الرسمي الطويل، والاسم الرسمي بيتسجل في المصدر */
const DISPLAY = { 'اللغة الإنجليزية (لغة أجنبية أولى)': 'اللغة الإنجليزية' };
const CORE_ORDER = ['اللغة العربية', 'الرياضيات', 'العلوم', 'اللغة الإنجليزية', 'الدراسات الاجتماعية',
  'الكمبيوتر وتكنولوجيا المعلومات والاتصالات', 'التربية الدينية الإسلامية', 'التربية الدينية المسيحية'];

function main() {
  const [out, ...inputs] = process.argv.slice(2);
  if (!out || !inputs.length) {
    console.error('usage: node tools/curriculum-build.js out.js wave1.json [wave2.json ...]');
    process.exit(2);
  }
  const books = [];
  const byGrade = {};
  const byTrack = {};
  inputs.forEach((file) => {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    (doc.books || []).forEach((b) => {
      /* الصف ممكن ييجي مع مساره: «الصف الثاني الثانوي - مسار الأعمال». المسار
         بيتسجل لوحده عشان التطبيق يحط كل مادة تحت مسارها. */
      const parts = String(b.grade || '').split(' - ');
      const gradeName = parts[0].trim();
      const trackName = parts.length > 1 ? parts.slice(1).join(' - ').trim() : '';
      const gid = GRADE_ID[gradeName];
      if (!gid) { console.warn('skip (unknown grade):', b.grade, b.subject); return; }
      const official = b.subject;
      const disp = DISPLAY[official] || official;
      const units = (b.units || []).map((u) => ({
        number: u.number,
        title: u.title,
        lessons: (u.lessons || []).map((l) => {
          const page = Number(l.printed_page);
          /* صفحة مش معروفة (null) معناها إن الدرس موجود ومكانه محفوظ، بس مفيش رقم
             يتكتب — الرقم الغلط أسوأ من الرقم الغايب */
          return Number.isFinite(page) && page > 0
            ? { order: l.order, title: l.title, page: page }
            : { order: l.order, title: l.title };
        }),
      }));
      /* المادة بتتسجل لكل صف ولكل مسار قبل أي فحص تكرار: المادة المشتركة بين
         مسارين ليها كتاب واحد، بس لازم تظهر في قايمة كل مسار بتاعها. */
      const subjRec = { ar: disp, en: SUBJ_EN[official] || official, lessons: units.reduce((a, u) => a.concat(u.lessons.map((l) => l.title)), []) };
      if (!byGrade[gid]) byGrade[gid] = [];
      if (!byGrade[gid].some((x) => x.ar === disp)) byGrade[gid].push(subjRec);
      if (trackName) {
        if (!byTrack[gid]) byTrack[gid] = {};
        if (!byTrack[gid][trackName]) byTrack[gid][trackName] = [];
        if (!byTrack[gid][trackName].some((x) => x.ar === disp)) byTrack[gid][trackName].push(subjRec);
      }
      const key = gid + '|' + disp;
      /* نفس المادة بنفس الصف ونفس المسار في سجلين (زي الرياضيات البحتة والتطبيقية
         في علمي رياضة): بتتجمع مادة واحدة ووحداتها ورا بعضها بترتيب الملف. نفس
         المادة في مسار تاني بكتاب واحد: بيتحفظ الأول وبس. */
      const same = books.filter((x) => x.key === key);
      if (same.length) {
        const twin = same.filter((x) => (x.track || '') === trackName)[0];
        if (!twin) { console.warn('duplicate book, keeping the first:', key); return; }
        const merged = twin.book.units.concat(units);
        merged.forEach((u, ix) => { u.number = ix + 1; });
        twin.book.units = merged;
        console.warn('merged into one subject:', key, '->', merged.length, 'units');
        return;
      }
      books.push({
        key,
        track: trackName,
        book: {
          term: b.term, termEn: 'First term', year: b.year,
          /* الكتاب واحد لكل المسارات، فاسم المسار ما بيتكتبش في مصدره: الطالب في
             مسار الأعمال ما يشوفش «مسار الطب» على كتابه. */
          source: 'كتاب الوزارة — ' + official + '، ' + gradeName + ', الترم الأول',
          sourceEn: 'the ministry book — ' + (SUBJ_EN[official] || official) + ', ' + (GRADE_EN[gradeName] || '') + ', first term',
          officialName: official,
          units,
        },
      });
    });
  });
  Object.keys(byGrade).forEach((g) => {
    byGrade[g].sort((a, b) => {
      const ia = CORE_ORDER.indexOf(a.ar), ib = CORE_ORDER.indexOf(b.ar);
      return (ia < 0 ? 90 : ia) - (ib < 0 ? 90 : ib);
    });
  });
  const head = '/* هيكل مناهج الوزارة (وحدات ودروس وأرقام صفحات، من غير نص الكتاب).\n'
    + '   ملف مولَّد بـ tools/curriculum-build.js — متعدّلش فيه بإيدك. */\n';
  fs.writeFileSync(out, head
    + 'window.XS_BOOKS=' + JSON.stringify(books) + ';\n'
    + 'window.XS_SUBJECTS=' + JSON.stringify(byGrade) + ';\n'
    + (Object.keys(byTrack).length ? 'window.XS_TRACK_SUBJECTS=' + JSON.stringify(byTrack) + ';\n' : ''), 'utf8');
  const lessons = books.reduce((a, x) => a + x.book.units.reduce((n, u) => n + u.lessons.length, 0), 0);
  const units = books.reduce((a, x) => a + x.book.units.length, 0);
  console.log('wrote ' + out + ': ' + books.length + ' books, ' + units + ' units, ' + lessons + ' lessons');
  Object.keys(byGrade).sort().forEach((g) => console.log('  ' + g + ': ' + byGrade[g].map((s) => s.ar).join(' · ')));
  Object.keys(byTrack).forEach((g) => Object.keys(byTrack[g]).forEach((t) => console.log('  ' + g + ' [' + t + ']: ' + byTrack[g][t].map((s) => s.ar).join(' · '))));
}
main();
