const express = require('express');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const router = express.Router();

router.get('/', authenticate, async (req, res) => {
  try {
    const { category, contentType, search, personalized } = req.query;
    const userId = req.user.id;

    console.log(`📥 Raw req.query:`, JSON.stringify(req.query));
    console.log(`📥 Resources request - User: ${userId}, Role: ${req.user.role}, Personalized param: ${personalized} (type: ${typeof personalized})`);
    console.log(`📥 Query params:`, { category, contentType, search, personalized });

    const isPersonalized = personalized === 'true' || personalized === true;


    let hasPersonalizationColumns = false;
    try {

      await pool.query('SELECT 1');
      
      const columnCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_schema = 'public'
        AND table_name = 'resources' 
        AND column_name IN ('test_types', 'severity_levels', 'priority')
      `);
      hasPersonalizationColumns = columnCheck.rows.length === 3;
      console.log(`📊 Personalization columns check: ${hasPersonalizationColumns ? '✅ EXISTS' : '❌ MISSING'}`);
      if (hasPersonalizationColumns) {
        console.log(`   Found columns: ${columnCheck.rows.map(r => r.column_name).join(', ')}`);
      } else {
        console.log(`   Expected 3 columns, found: ${columnCheck.rows.length}`);
        console.log(`   Columns found: ${columnCheck.rows.map(r => r.column_name).join(', ') || 'NONE'}`);
      }
    } catch (colError) {

      console.warn('Could not check for personalization columns, using backward-compatible mode:', colError.message);
      hasPersonalizationColumns = false;
    }
    
    console.log(`🔍 Personalization check: personalized=${personalized}, isPersonalized=${isPersonalized}, role=${req.user.role}, hasColumns=${hasPersonalizationColumns}`);
    console.log(`🔍 Full request details:`, {
      personalizedParam: personalized,
      isPersonalized,
      userRole: req.user.role,
      hasColumns: hasPersonalizationColumns,
      userId: userId
    });
    
    let query = '';
    const params = [];
    let paramCount = 0;

    const appendStandardFilters = () => {
      if (category) {
        paramCount++;
        query += ` AND category = $${paramCount}`;
        params.push(category);
      }

      if (contentType) {
        paramCount++;
        query += ` AND content_type = $${paramCount}`;
        params.push(contentType);
      }

      if (search) {
        paramCount++;


        query += ` AND (
          title ILIKE $${paramCount}
          OR description ILIKE $${paramCount}
          OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE t ILIKE $${paramCount})
        )`;
        params.push(`%${search}%`);
      }
    };

    if (isPersonalized && req.user.role === 'student' && hasPersonalizationColumns) {
      query = 'SELECT * FROM resources WHERE is_active = true';

      const testResults = await pool.query(
        `SELECT test_type, severity 
         FROM screening_results 
         WHERE user_id = $1 
         ORDER BY created_at DESC 
         LIMIT 3`,
        [userId]
      );

      console.log(`🔍 Personalization check - User ${userId}, Test results: ${testResults.rows.length}`);

      if (testResults.rows.length > 0) {
        console.log(`📊 Test results found:`, testResults.rows.map(r => `${r.test_type}:${r.severity}`));
        console.log(`📊 Test results details:`, JSON.stringify(testResults.rows, null, 2));

        const personalizedResourcesCheck = await pool.query(`
          SELECT COUNT(*) as count 
          FROM resources 
          WHERE is_active = true 
          AND test_types IS NOT NULL 
          AND array_length(test_types, 1) > 0
        `);
        const personalizedCount = parseInt(personalizedResourcesCheck.rows[0].count);
        console.log(`📚 Total personalized resources in DB: ${personalizedCount}`);

        const sampleResources = await pool.query(`
          SELECT DISTINCT severity_levels 
          FROM resources 
          WHERE is_active = true 
          AND severity_levels IS NOT NULL 
          AND array_length(severity_levels, 1) > 0
          LIMIT 5
        `);
        console.log(`📋 Sample severity_levels in resources:`, sampleResources.rows.map(r => r.severity_levels));


        const conditions = [];
        
        testResults.rows.forEach((result) => {

          const testTypeParam = paramCount + 1;
          const severityParam = paramCount + 2;
          
          conditions.push(
            `($${testTypeParam}::text = ANY(test_types) AND $${severityParam}::text = ANY(severity_levels))`
          );
          params.push(result.test_type);
          params.push(result.severity);
          paramCount += 2;
        });

        if (conditions.length > 0) {
          query += ` AND (${conditions.join(' OR ')})`;
          console.log(`✅ Added personalization filter for ${conditions.length} test result(s)`);
          console.log(`🔍 Query params:`, params);
          console.log(`🔍 Full query: ${query}`);

          const matchCheckQuery = `SELECT COUNT(*) as count FROM resources WHERE is_active = true AND (${conditions.join(' OR ')})`;
          const matchCheck = await pool.query(matchCheckQuery, params);
          console.log(`🎯 Matching resources found: ${matchCheck.rows[0].count}`);

          if (parseInt(matchCheck.rows[0].count) === 0 && personalizedCount > 0) {
            console.log(`⚠️ No exact matches found, trying fallback: match by test type only`);
            const fallbackConditions = [];
            const fallbackParams = [];
            let fallbackParamCount = 0;

            const uniqueTestTypes = [...new Set(testResults.rows.map(r => r.test_type))];
            uniqueTestTypes.forEach((testType) => {
              fallbackParamCount++;
              fallbackConditions.push(`$${fallbackParamCount}::text = ANY(test_types)`);
              fallbackParams.push(testType);
            });
            
            query = 'SELECT * FROM resources WHERE is_active = true';
            query += ` AND (${fallbackConditions.join(' OR ')})`;
            params.length = 0;
            params.push(...fallbackParams);
            paramCount = fallbackParams.length;
            console.log(`🔄 Using fallback query: ${query}`);
            console.log(`🔄 Fallback params:`, params);
          }
        }


        if (hasPersonalizationColumns) {
          appendStandardFilters();
          query += ' ORDER BY COALESCE(priority, 0) DESC, created_at DESC LIMIT 20';
        } else {
          appendStandardFilters();
          query += ' ORDER BY created_at DESC LIMIT 20';
        }
      } else {

        console.log(`⚠️ No test results found for user ${userId}, returning general resources`);
        query = 'SELECT * FROM resources WHERE is_active = true';
        if (hasPersonalizationColumns) {
          query += ' AND (test_types IS NULL OR array_length(test_types, 1) IS NULL)';
          appendStandardFilters();
          query += ' ORDER BY COALESCE(priority, 0) DESC, created_at DESC LIMIT 20';
        } else {

          appendStandardFilters();
          query += ' ORDER BY created_at DESC LIMIT 20';
        }
      }
    } else {

      query = 'SELECT * FROM resources WHERE is_active = true';
      appendStandardFilters();

      if (hasPersonalizationColumns) {
        query += ' ORDER BY COALESCE(priority, 0) DESC, created_at DESC LIMIT 20';
      } else {
        query += ' ORDER BY created_at DESC LIMIT 20';
      }
    }

    const result = await pool.query(query, params);
    
    console.log(`📦 Found ${result.rows.length} resources for user ${userId} (personalized: ${personalized === 'true' && hasPersonalizationColumns})`);
    if (result.rows.length > 0 && personalized === 'true' && hasPersonalizationColumns) {
      console.log(`📋 Sample resource test_types:`, result.rows[0].test_types);
      console.log(`📋 Sample resource severity_levels:`, result.rows[0].severity_levels);
    }

    let testResultsCount = null;
    if (isPersonalized && req.user.role === 'student') {
      try {
        const countResult = await pool.query(
          'SELECT COUNT(*) as count FROM screening_results WHERE user_id = $1', 
          [userId]
        );
        testResultsCount = parseInt(countResult.rows[0].count);
      } catch (countError) {
        console.warn('Could not get test results count:', countError.message);
      }
    }

    if (isPersonalized && hasPersonalizationColumns && result.rows.length === 0) {
      const testResults = await pool.query(
        `SELECT test_type, severity 
         FROM screening_results 
         WHERE user_id = $1 
         ORDER BY created_at DESC 
         LIMIT 3`,
        [userId]
      );
      
      if (testResults.rows.length > 0) {

        const checkQuery = await pool.query(
          `SELECT COUNT(*) as count FROM resources 
           WHERE is_active = true 
           AND test_types IS NOT NULL 
           AND array_length(test_types, 1) > 0`,
          []
        );
        
        if (parseInt(checkQuery.rows[0].count) === 0) {
          console.warn('⚠️ No personalized resources found in database. Run seed script to add resources.');
        } else {
          console.warn(`⚠️ No matching resources found for test results: ${testResults.rows.map(r => `${r.test_type}:${r.severity}`).join(', ')}`);
        }
      }
    }
    
    res.json({ 
      resources: result.rows,
      personalized: isPersonalized && hasPersonalizationColumns,
      testResultsCount: testResultsCount
    });
  } catch (error) {
    console.error('Get resources error:', error);
    console.error('Error details:', {
      message: error.message,
      code: error.code,
      detail: error.detail,
      hint: error.hint
    });
    res.status(500).json({ 
      message: 'Failed to fetch resources',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

router.get('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      'SELECT * FROM resources WHERE id = $1 AND is_active = true',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Resource not found' });
    }

    await pool.query(
      `INSERT INTO progress_tracking (user_id, activity_type, notes)
       VALUES ($1, $2, $3)`,
      [req.user.id, 'resource_view', `Viewed resource: ${result.rows[0].title}`]
    );

    res.json({ resource: result.rows[0] });
  } catch (error) {
    console.error('Get resource error:', error);
    res.status(500).json({ message: 'Failed to fetch resource' });
  }
});

router.get('/meta/categories', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT category FROM resources WHERE is_active = true AND category IS NOT NULL`
    );
    res.json({ categories: result.rows.map(r => r.category) });
  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({ message: 'Failed to fetch categories' });
  }
});

router.get('/meta/content-types', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT content_type FROM resources WHERE is_active = true AND content_type IS NOT NULL`
    );
    res.json({ contentTypes: result.rows.map(r => r.content_type) });
  } catch (error) {
    console.error('Get content types error:', error);
    res.status(500).json({ message: 'Failed to fetch content types' });
  }
});

module.exports = router;
