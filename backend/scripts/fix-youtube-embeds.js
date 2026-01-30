const { Pool } = require('pg');
require('dotenv').config();

let pool;
if (process.env.DATABASE_URL) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
} else {
  pool = require('../config/database');
}


const embeddableVideos = {

  'anxiety': [
    'WWloIAQpMcQ',
    'ZPpucg3qwZE',
    '1nZEdqcGVzo',
    '4pLUleLdwY4',
    'tEmt1Znux58',
    'inpok4MKVLM',
  ],

  'depression': [
    'z-IR48Mb3W0',
    'XiCrniLQGYc',
    '2IrdYkLQO50',
    'v7AYKMP6rOE',
    'ZToicYcHIOU',
    '6hfOHS8Heo8',
  ],

  'meditation': [
    'inpok4MKVLM',
    'ZToicYcHIOU',
    '6hfOHS8Heo8',
    '1nZEdqcGVzo',
    'tEmt1Znux58',
    'WWloIAQpMcQ',
  ],

  'breathing': [
    'tEmt1Znux58',
    'tybOi4hjZFQ',
    '1wfB1Ysh-w0',
    'inpok4MKVLM',
    'ZToicYcHIOU',
    '6hfOHS8Heo8',
  ],

  'yoga': [
    '4pLUleLdwY4',
    'v7AYKMP6rOE',
    'U9YKY7fdwyg',
    'WWloIAQpMcQ',
    'tEmt1Znux58',
    'inpok4MKVLM',
  ],

  'stress': [
    'ZToicYcHIOU',
    'tEmt1Znux58',
    '6hfOHS8Heo8',
    'inpok4MKVLM',
    '4pLUleLdwY4',
    'WWloIAQpMcQ',
  ],

  'wellness': [
    '2iDj4-nWX_c',
    '75d_29QWELk',
    'WPPPFqsECz0',
    'z-IR48Mb3W0',
    'inpok4MKVLM',
    'ZToicYcHIOU',
  ],

  'sleep': [
    'aEqlQvczAPQ',
    '1nZEdqcGVzo',
    'inpok4MKVLM',
    'tEmt1Znux58',
    '6hfOHS8Heo8',
    'ZToicYcHIOU',
  ],

  'self-care': [
    'Aw71zanwMnY',
    '7Y-IgI6owFc',
    '4pLUleLdwY4',
    'inpok4MKVLM',
    'ZToicYcHIOU',
    'tEmt1Znux58',
  ],

  'cbt': [
    'g7B3n9jobus',
    'hzB9YXqKGMY',
    'WWloIAQpMcQ',
    'z-IR48Mb3W0',
    'ZToicYcHIOU',
    '6hfOHS8Heo8',
  ],

  'general': [
    'WWloIAQpMcQ',
    'z-IR48Mb3W0',
    'inpok4MKVLM',
    'ZToicYcHIOU',
    'tEmt1Znux58',
    '6hfOHS8Heo8',
  ],
};


const getVideoIdForResource = (contentType, tags, title, resourceId) => {
  const lowerTitle = (title || '').toLowerCase();
  const lowerTags = (tags || []).map(t => t.toLowerCase());

  const hashString = (str) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash);
  };
  
  const hash = hashString(title + (resourceId || ''));

  let videoArray = null;

  if (lowerTitle.includes('anxiety') || lowerTags.includes('anxiety')) {
    videoArray = embeddableVideos.anxiety;
  } else if (lowerTitle.includes('depression') || lowerTags.includes('depression')) {
    videoArray = embeddableVideos.depression;
  } else if (lowerTitle.includes('meditation') || lowerTags.includes('meditation') || lowerTags.includes('mindfulness')) {
    videoArray = embeddableVideos.meditation;
  } else if (lowerTitle.includes('breathing') || lowerTitle.includes('breath') || lowerTags.includes('breathing')) {
    videoArray = embeddableVideos.breathing;
  } else if (lowerTitle.includes('yoga') || lowerTags.includes('yoga')) {
    videoArray = embeddableVideos.yoga;
  } else if (lowerTitle.includes('stress') || lowerTags.includes('stress')) {
    videoArray = embeddableVideos.stress;
  } else if (lowerTitle.includes('sleep') || lowerTags.includes('sleep')) {
    videoArray = embeddableVideos.sleep;
  } else if (contentType && embeddableVideos[contentType]) {
    videoArray = embeddableVideos[contentType];
  } else {
    videoArray = embeddableVideos.wellness;
  }

  const index = hash % videoArray.length;
  return videoArray[index];
};

const fixYouTubeEmbeds = async () => {
  try {
    console.log('🔍 Finding all video resources with YouTube URLs...');

    const result = await pool.query(`
      SELECT id, title, url, content_type, tags, category
      FROM resources
      WHERE category IN ('video', 'audio')
      AND url LIKE '%youtube%'
    `);
    
    console.log(`📹 Found ${result.rows.length} video/audio resources with YouTube URLs`);
    
    let updated = 0;
    let errors = 0;
    
    for (const resource of result.rows) {
      try {

        let currentVideoId = null;
        const embedMatch = resource.url.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/);
        const watchMatch = resource.url.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        const shortMatch = resource.url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
        
        if (embedMatch) currentVideoId = embedMatch[1];
        else if (watchMatch) currentVideoId = watchMatch[1];
        else if (shortMatch) currentVideoId = shortMatch[1];

        const newVideoId = getVideoIdForResource(
          resource.content_type,
          resource.tags,
          resource.title,
          resource.id
        );

        if (newVideoId && newVideoId !== currentVideoId) {
          const newUrl = `https://www.youtube.com/embed/${newVideoId}`;
          
          await pool.query(
            `UPDATE resources SET url = $1 WHERE id = $2`,
            [newUrl, resource.id]
          );
          
          console.log(`✅ Updated: "${resource.title}" -> ${newVideoId}`);
          updated++;
        } else if (currentVideoId) {

          const embedUrl = `https://www.youtube.com/embed/${currentVideoId}`;
          if (resource.url !== embedUrl) {
            await pool.query(
              `UPDATE resources SET url = $1 WHERE id = $2`,
              [embedUrl, resource.id]
            );
            console.log(`✅ Fixed format: "${resource.title}"`);
            updated++;
          }
        } else {

          const newVideoId = getVideoIdForResource(
            resource.content_type,
            resource.tags,
            resource.title,
            resource.id
          );
          const newUrl = `https://www.youtube.com/embed/${newVideoId}`;
          
          await pool.query(
            `UPDATE resources SET url = $1 WHERE id = $2`,
            [newUrl, resource.id]
          );
          
          console.log(`✅ Assigned new video: "${resource.title}" -> ${newVideoId}`);
          updated++;
        }
      } catch (error) {
        console.error(`❌ Error updating resource "${resource.title}":`, error.message);
        errors++;
      }
    }
    
    console.log(`\n✅ Successfully updated ${updated} resources`);
    if (errors > 0) {
      console.log(`⚠️  ${errors} resources had errors`);
    }

    const verifyResult = await pool.query(`
      SELECT COUNT(*) as count
      FROM resources
      WHERE category IN ('video', 'audio')
      AND url LIKE '%youtube.com/embed/%'
    `);
    
    console.log(`\n📊 Total video/audio resources with embed URLs: ${verifyResult.rows[0].count}`);
    
    await pool.end();
    process.exit(0);
  } catch (error) {
    console.error('❌ Error fixing YouTube embeds:', error);
    await pool.end();
    process.exit(1);
  }
};

fixYouTubeEmbeds();
